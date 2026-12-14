import { cancelAll, getQueue, holdQueue, pauseQueue } from "../automation/queue";
import { startWatches, stopWatches } from "../automation/watch";
import { useQuickActions } from "../automation/QuickActions";
import { useCallback, useLayoutEffect, useReducer, useRef, useState, type ComponentProps, type PropsWithChildren } from "react";
import { WorkspaceContext, ToolContext } from "./session";
import { tools, type ToolId } from "./catalog";
import { checkWork, needsQueueGuard, GuardContext, type Action, type Guard, type Status } from "./guards";
import { useWorkspacePrefs } from "./preferences";
import { changeTab, isAutomation, type WorkId } from "./tabs";
import { ColorTransfer, createColorTransfer } from "./colorTransfer";

export function ToolProvider({ id, active, children }: PropsWithChildren<{ id: ToolId; active: boolean }>) {
  return <ToolContext.Provider value={{ id, active }}>{children}</ToolContext.Provider>;
}

type Prompt = { action: Action; busy: boolean; ids: WorkId[] };
const name = (id: WorkId) => isAutomation(id) ? id : tools.find(tool => tool.id === id)!.name;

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

function WorkDialog({ prompt, finish }: { prompt: Prompt; finish: (discard: boolean, goTo?: WorkId) => void }) {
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
  useLayoutEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    void startWatches().catch(console.error);
    return () => { void stopWatches().catch(console.error); };
  }, []);
  const [colors] = useState(createColorTransfer);
  const quick = useQuickActions();
  const [tabs, dispatch] = useReducer(changeTab, { opened: [], mru: [], active: null, page: "Home" });
  const [prefs, setPrefs] = useWorkspacePrefs();
  // Native callbacks and transfers need current flags even before a React paint.
  const statuses = useRef(new Map<WorkId, Status>());
  const transfers = useRef(new Set<ToolId>());
  const installLock = useRef(false);
  const [installing, setInstallState] = useState(false);
  const [busyIds, setBusyIds] = useState(new Set<WorkId>());
  const [transferIds, setTransferIds] = useState(new Set<ToolId>());
  const [queuePrompt, setQueuePrompt] = useState<"prompt" | "canceling">();
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const pending = useRef<{ resolve?: (ok: boolean) => void } | null>(null);
  const overlays = useRef(new Set<() => void>());
  const onGoTo = useCallback((dismiss: () => void) => {
    overlays.current.add(dismiss);
    return () => { overlays.current.delete(dismiss); };
  }, []);
  const canStartEntry = useCallback(() => !installLock.current && !pending.current
    && !document.querySelector('[aria-modal="true"], dialog[open]'), []);

  const report = useCallback((id: WorkId, status?: Status) => {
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
    holdQueue(value);
    installLock.current = value;
    setInstallState(value);
  }, []);

  const attempt = useCallback((action: Action, id?: WorkId) => {
    if (installLock.current || pending.current) return false;
    const target = action === "quit" || action === "install" ? undefined : id;
    const work = checkWork(statuses.current, transfers.current, action, target);
    if (!work) return true;
    setPrompt({ action, ...work });
    if (work.busy) {
      // Deny immediately and suppress further prompts until the notice is dismissed.
      pending.current = {};
      return false;
    }
    return new Promise<boolean>(done => {
      pending.current = { resolve: approved => {
        const now = checkWork(statuses.current, transfers.current, action, target);
        done(approved && !now?.busy && !now?.ids.some(key => !work.ids.includes(key)));
      } };
    });
  }, []);
  const guard = useCallback<Guard>(async (action, id) => {
    if (action !== "quit" && action !== "install") return attempt(action, id);
    if (installLock.current || pending.current) return false;
    holdQueue(true);
    try {
      if (needsQueueGuard(action)) {
        const proceed = await new Promise<boolean>(resolve => {
          pending.current = { resolve };
          setQueuePrompt("prompt");
        });
        if (!proceed) return false;
      }
      return await attempt(action, id);
    } finally {
      holdQueue(false);
    }
  }, [attempt]);

  async function finishQueue(cancel: boolean, resume = false) {
    if (queuePrompt === "canceling") return;
    if (cancel) {
      setQueuePrompt("canceling");
      await cancelAll();
      // Give panel finally blocks and their layout effects a paint before the dirty guard.
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (resume) pauseQueue(false);
    setQueuePrompt(undefined);
    finish(cancel, resume ? "Queue" : undefined);
  }

  function finish(discard: boolean, goTo?: WorkId) {
    setPrompt(null);
    pending.current?.resolve?.(discard);
    pending.current = null;
    if (goTo) {
      for (const dismiss of overlays.current) dismiss();
      dispatch(isAutomation(goTo) ? { page: goTo } : { open: goTo });
    }
  }

  function closeTab(id: ToolId, onApproved: () => void) {
    function close() { onApproved(); quick.stagePreset(id, undefined); dispatch({ close: id }); }
    const result = attempt("close", id);
    if (result === true) close();
    else if (result) void result.then(ok => { if (ok) close(); });
  }

  return (
    <WorkspaceContext.Provider value={{ quick, tabs, dispatch, prefs, setPrefs, report, closeTab,
      installing, prompting: !!prompt || !!queuePrompt, isPrompting: () => !!pending.current, onGoTo,
      canStartEntry, setInstalling, setTransferring, claimTransfer,
      transferring: id => transferIds.has(id),
      busy: id => busyIds.has(id) || transferIds.has(id) }}>
      <GuardContext.Provider value={guard}>
        <ColorTransfer.Provider value={colors}>{children}</ColorTransfer.Provider>
      </GuardContext.Provider>
      {queuePrompt && <Modal className="ws-guard" role="alertdialog" aria-labelledby="queue-title"
        onDismiss={() => void finishQueue(false)}>
        <strong className="wwk-dialog-head" id="queue-title">Queue has pending work</strong>
        <div className="wwk-dialog-body">
          {queuePrompt === "canceling" ? "Canceling jobs and cleaning up…" :
            "Wait for jobs to finish or cancel them before continuing. Completed files will be kept."}
        </div>
        {queuePrompt === "prompt" && <div className="wwk-dialog-foot" style={{ flexWrap: "wrap" }}>
          <button className="wwk-btn primary" onClick={() => void finishQueue(false)}>Stay here</button>
          {getQueue().paused && <button className="wwk-btn" onClick={() => void finishQueue(false, true)}>Resume queue</button>}
          <button className="wwk-btn" onClick={() => void finishQueue(true)}>Cancel jobs and continue</button>
        </div>}
      </Modal>}
      {prompt && <WorkDialog prompt={prompt} finish={finish} />}
    </WorkspaceContext.Provider>
  );
}
