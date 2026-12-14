import { createContext, useCallback, useContext, useLayoutEffect, useReducer, useRef, useState,
  type ComponentProps, type Dispatch, type PropsWithChildren, type SetStateAction } from "react";
import { tools, type ToolId } from "./catalog";
import { checkWork, GuardContext, type Action, type Guard, type Status } from "./guards";
import { useWorkspacePrefs, type Prefs } from "./preferences";
import { changeTab, type Tabs } from "./tabs";

export { useGuard } from "./guards";

interface Session {
  tabs: Tabs;
  dispatch: Dispatch<Parameters<typeof changeTab>[1]>;
  prefs: Prefs;
  setPrefs: Dispatch<SetStateAction<Prefs>>;
  busy: (id: ToolId) => boolean;
  transferring: (id: ToolId) => boolean;
  setTransferring: (id: ToolId, value: boolean) => void;
  claimTransfer: (id: ToolId) => boolean;
  installing: boolean;
  prompting: boolean;
  canStartEntry: () => boolean;
  setInstalling: (value: boolean) => void;
  closeTab: (id: ToolId, onApproved: () => void) => void;
  report: (id: ToolId, status?: Status) => void;
}

const WorkspaceContext = createContext<Session | null>(null);
const ToolContext = createContext<{ id: ToolId; active: boolean } | null>(null);

export function useWorkspace() {
  const session = useContext(WorkspaceContext);
  if (!session) throw new Error("Workspace needs a SessionProvider");
  return session;
}

export function useTool() { return useContext(ToolContext); }

export function ToolProvider({ id, active, children }: PropsWithChildren<{ id: ToolId; active: boolean }>) {
  return <ToolContext.Provider value={{ id, active }}>{children}</ToolContext.Provider>;
}

export function useToolStatus(busy: boolean, dirty: boolean) {
  const id = useTool()?.id;
  const report = useContext(WorkspaceContext)?.report;
  useLayoutEffect(() => {
    if (id && report) report(id, { busy, dirty });
  }, [id, report, busy, dirty]);
  useLayoutEffect(() => () => { if (id && report) report(id); }, [id, report]);
}

/** Count overlapping async reads and dialogs until the last one settles. */
export function usePending() {
  const [count, setCount] = useState(0);
  const track = useCallback(<T,>(promise: Promise<T>) => {
    setCount(n => n + 1);
    return promise.finally(() => setCount(n => n - 1));
  }, []);
  return [count > 0, track] as const;
}

type Prompt = { action: Action; busy: boolean; ids: ToolId[] };
const name = (id: ToolId) => tools.find(tool => tool.id === id)!.name;

export function Modal({ onDismiss, className, children, ...props }: ComponentProps<"dialog"> & { onDismiss(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    if (element.showModal) element.showModal();
    else element.open = true;
    element.querySelector<HTMLElement>("input, button")?.focus();
    return () => {
      element.close?.();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  return (
    <dialog {...props} ref={dialog} className={`wwk-dialog ws-modal ${className}`} aria-modal="true"
      onCancel={event => { event.preventDefault(); onDismiss(); }}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); onDismiss(); }
        if (event.key !== "Tab") return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>("input:enabled, button:enabled");
        const first = controls[0], last = controls[controls.length - 1];
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}>
      {children}
    </dialog>
  );
}

function WorkDialog({ prompt, finish }: { prompt: Prompt; finish: (discard: boolean, goTo?: ToolId) => void }) {
  const { action, busy, ids } = prompt;
  const discard = { close: "Discard and close", replace: "Discard and replace", quit: "Discard and quit",
    install: "Discard and install" };
  return (
    <Modal className="ws-guard" role="alertdialog" aria-labelledby="guard-title"
      aria-describedby="guard-message" onDismiss={() => finish(false)}>
      <strong className="wwk-dialog-head" id="guard-title">{busy ? "Work in progress" : "Discard unsaved changes?"}</strong>
      <div className="wwk-dialog-body" id="guard-message">
        {busy ? "Wait for these tools to finish before continuing." : "You’ll lose unsaved changes in the following tools."}
        <p>{ids.map(name).join(", ")}</p>
      </div>
      <div className="wwk-dialog-foot">
        <button className="wwk-btn primary" onClick={() => finish(false)}>{busy ? "Stay here" : "Keep editing"}</button>
        {busy ? ids.map(id => (
          <button className="wwk-btn" key={id} onClick={() => finish(false, id)}>Go to {name(id)}</button>
        )) : <button className="wwk-btn" onClick={() => finish(true)}>{discard[action]}</button>}
      </div>
    </Modal>
  );
}

export function SessionProvider({ children }: PropsWithChildren) {
  const [tabs, dispatch] = useReducer(changeTab, { opened: [], mru: [], active: null, page: "Home" });
  const [prefs, setPrefs] = useWorkspacePrefs();
  // Native callbacks and transfers need current flags even before a React paint.
  const statuses = useRef(new Map<ToolId, Status>());
  const transfers = useRef(new Set<ToolId>());
  const installLock = useRef(false);
  const [installing, setInstallState] = useState(false);
  const [busyIds, setBusyIds] = useState(new Set<ToolId>());
  const [transferIds, setTransferIds] = useState(new Set<ToolId>());
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const pending = useRef<{ resolve?: (ok: boolean) => void } | null>(null);
  const canStartEntry = useCallback(() => !installLock.current && !pending.current
    && !document.querySelector('[aria-modal="true"], dialog[open]'), []);

  const report = useCallback((id: ToolId, status?: Status) => {
    const wasBusy = statuses.current.get(id)?.busy;
    if (status) statuses.current.set(id, status);
    else statuses.current.delete(id);
    if (!!wasBusy !== !!status?.busy) {
      setBusyIds(new Set([...statuses.current].filter(([, item]) => item.busy).map(([key]) => key)));
    }
  }, []);
  const setTransferring = useCallback((id: ToolId, value: boolean) => {
    if (value) transfers.current.add(id);
    else transfers.current.delete(id);
    setTransferIds(new Set(transfers.current));
  }, []);
  // Two requests can pass an async guard in the same turn. Claim the tool synchronously.
  const claimTransfer = useCallback((id: ToolId) => {
    if (installLock.current || pending.current || transfers.current.has(id) || statuses.current.get(id)?.busy) return false;
    setTransferring(id, true);
    return true;
  }, [setTransferring]);
  const setInstalling = useCallback((value: boolean) => {
    installLock.current = value;
    setInstallState(value);
  }, []);

  const attempt = useCallback((action: Action, id?: ToolId) => {
    if (installLock.current || pending.current) return false;
    const target = action === "quit" || action === "install" ? undefined : id;
    const work = checkWork(statuses.current, transfers.current, target);
    if (!work) return true;
    setPrompt({ action, ...work });
    if (work.busy) {
      // Deny immediately and suppress further prompts until the notice is dismissed.
      pending.current = {};
      return false;
    }
    return new Promise<boolean>(done => {
      pending.current = { resolve: approved => {
        const now = checkWork(statuses.current, transfers.current, target);
        done(approved && !now?.busy && !now?.ids.some(key => !work.ids.includes(key)));
      } };
    });
  }, []);
  const guard = useCallback<Guard>(async (action, id) => attempt(action, id), [attempt]);

  function finish(discard: boolean, goTo?: ToolId) {
    setPrompt(null);
    pending.current?.resolve?.(discard);
    pending.current = null;
    if (goTo) dispatch({ open: goTo });
  }

  function closeTab(id: ToolId, onApproved: () => void) {
    function close() { onApproved(); dispatch({ close: id }); }
    const result = attempt("close", id);
    if (result === true) close();
    else if (result) void result.then(ok => { if (ok) close(); });
  }

  return (
    <WorkspaceContext.Provider value={{ tabs, dispatch, prefs, setPrefs, report, closeTab,
      installing, prompting: !!prompt, canStartEntry, setInstalling, setTransferring, claimTransfer,
      transferring: id => transferIds.has(id),
      busy: id => busyIds.has(id) || transferIds.has(id) }}>
      <GuardContext.Provider value={guard}>{children}</GuardContext.Provider>
      {prompt && <WorkDialog prompt={prompt} finish={finish} />}
    </WorkspaceContext.Provider>
  );
}
