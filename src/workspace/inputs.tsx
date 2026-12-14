import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type ChangeEvent, type KeyboardEvent, type MouseEvent, type PropsWithChildren } from "react";
import { invoke } from "../invoke";
import { compatible, tools, type Input, type ToolId } from "./catalog";
import { remember } from "./preferences";
import { useGuard, useTool, useWorkspace } from "./session";

type Loader = (input: Input) => Promise<void>;
type LocalSource = string | (() => Promise<string | null>);
type OpenInput = (id: ToolId, input: Input) => Promise<boolean>;
type Registration = {
  open: OpenInput;
  local: (id: ToolId, source: LocalSource, expected?: Input["kind"]) => Promise<boolean>;
  register: (id: ToolId, load: Loader) => () => void;
  failed: (id: ToolId, error: unknown) => () => void;
};
const Inputs = createContext<Registration | null>(null);

async function inspect(source: LocalSource, expected?: Input["kind"]) {
  const path = typeof source === "string" ? source : await source();
  if (!path) return null;
  const input = await invoke<Input>("inspect_input", { path });
  if (!input) throw Error(`Could not inspect ${path}.`);
  if (expected && input.kind !== expected) {
    throw Error(expected === "file" ? "Choose a single file in this field." : "Choose a folder in this field.");
  }
  return input;
}

export function InputProvider({ children }: PropsWithChildren) {
  const { dispatch, setPrefs, claimTransfer, setTransferring } = useWorkspace();
  const guard = useGuard();
  const [error, setError] = useState("");
  const loaders = useRef(new Map<ToolId, Loader>());
  const failures = useRef(new Map<ToolId, unknown>());
  const waiting = useRef(new Map<ToolId, { resolve: (load: Loader) => void; reject: (error: unknown) => void }>());

  const api = useMemo<Registration>(() => {
    // Each promise identifies one request, independently of its path. StrictMode
    // registration replay can only resolve it once. Only the caller runs load().
    async function ready(id: ToolId) {
      const loader = loaders.current.get(id);
      if (loader) return loader;
      if (failures.current.has(id)) throw failures.current.get(id);
      // Bound only the wait for registration, never a user's decode or job.
      let timeout: number;
      return new Promise<Loader>((resolve, reject) => {
        waiting.current.set(id, { resolve, reject });
        timeout = window.setTimeout(() => reject(Error("The tool did not finish opening. Try again.")), 30000);
      }).finally(() => window.clearTimeout(timeout));
    }

    async function open(id: ToolId, input: Input, focus = true) {
      setError("");
      if (!compatible(input).some(tool => tool.id === id)) {
        setError(`${tools.find(tool => tool.id === id)?.name} cannot open ${input.path}. Choose a supported input.`);
        return false;
      }
      if (!await guard("replace", id) || !claimTransfer(id)) return false;
      try {
        if (focus) dispatch({ open: id });
        const load = await ready(id);
        await load(input);
        const item = { path: input.path, tool: id, at: Date.now() };
        setPrefs(prefs => remember(prefs, item));
        return true;
      } catch (e) {
        setError(`Could not open ${input.path}. ${String(e)}`);
        return false;
      } finally {
        waiting.current.delete(id);
        setTransferring(id, false);
      }
    }

    return {
      open,
      async local(id, source, expected) {
        // Lock the native picker/inspection separately. Canceling a dialog
        // never asks to discard edits, and the guard won't block its own read.
        if (!claimTransfer(id)) return false;
        let input: Input | null;
        try {
          input = await inspect(source, expected);
        } catch (e) {
          setError(String(e));
          return false;
        } finally {
          setTransferring(id, false);
        }
        return input ? open(id, input, false) : false;
      },
      register(id, load) {
        loaders.current.set(id, load);
        waiting.current.get(id)?.resolve(load);
        return () => { loaders.current.delete(id); };
      },
      failed(id, reason) {
        failures.current.set(id, reason);
        waiting.current.get(id)?.reject(reason);
        return () => { failures.current.delete(id); };
      },
    };
  }, [claimTransfer, dispatch, guard, setPrefs, setTransferring]);

  return (
    <Inputs.Provider value={api}>
      {children}
      {error && <div role="alert" className="row gap-2 center" style={{
        position: "fixed", bottom: 12, left: "10%", right: "10%", zIndex: 20, padding: 12, overflowWrap: "anywhere",
        background: "var(--surface)", border: "1px solid var(--error)", borderRadius: 8, boxShadow: "var(--shadow-md)",
      }}>
        <span style={{ flex: 1 }}>{error}</span>
        <button className="wwk-btn" onClick={() => setError("")}>Dismiss</button>
      </div>}
    </Inputs.Provider>
  );
}

export function useOpenInput(): OpenInput {
  const api = useContext(Inputs);
  if (!api) throw Error("Opening inputs requires InputProvider");
  return api.open;
}

export function LoadFailure({ id, error }: { id: ToolId; error: unknown }) {
  const api = useContext(Inputs);
  useLayoutEffect(() => api?.failed(id, error), [api, error, id]);
  return <p role="alert">Could not load this tool. {String(error)}</p>;
}

export function useInputLoader(load: Loader) {
  const api = useContext(Inputs);
  const id = useTool()?.id;
  const current = useRef(load);
  useLayoutEffect(() => { current.current = load; });
  // Passive registration lets StrictMode finish replaying mount cleanup
  // before a loader can commit resources such as the first PDF document.
  useEffect(() => {
    if (id && api) return api.register(id, input => current.current(input));
  }, [id, api]);

  return useCallback(async (source: LocalSource, expected?: Input["kind"]): Promise<boolean> => {
    if (api && id) return api.local(id, source, expected);
    // Standalone tools have no workspace or history.
    try {
      const input = await inspect(source, expected);
      if (!input) return false;
      await current.current(input);
      return true;
    } catch (e) { console.error(e); return false; }
  }, [api, id]);
}

/** One editable draft per tool, including the renamer's mutually exclusive fields. */
export function useSourcePath(load: (input: Input | null) => Promise<void>) {
  const [draft, setDraft] = useState<{ kind?: Input["kind"]; path: string } | null>(null);
  const latest = useRef<Input | undefined>(undefined);
  const committing = useRef<Promise<boolean> | null>(null);
  const select = useInputLoader(async input => {
    await load(input);
    latest.current = input;
    setDraft(null);
  });

  function commit() {
    if (!draft) return Promise.resolve(true);
    if (!committing.current) {
      // Empty typed paths explicitly clear the source. Picker cancellation
      // never reaches this branch. Neither event should permit a queued Run.
      const pending = draft.path.trim() ? select(draft.path, draft.kind) : load(null).then(() => {
        latest.current = undefined;
        setDraft(null);
        return false;
      });
      committing.current = pending.finally(() => {
        committing.current = null;
      });
    }
    return committing.current;
  }

  function field(path: string, kind?: Input["kind"]) {
    return {
      value: draft && draft.kind === kind ? draft.path : path,
      onChange: (event: ChangeEvent<HTMLInputElement>) => setDraft({ kind, path: event.target.value }),
      onBlur: () => { void commit(); },
      onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") { event.preventDefault(); void commit(); }
      },
    };
  }

  function action(run: (input?: Input) => void) {
    return {
      // Keep focus until click. A blur-triggered transfer would make the pane
      // inert between mousedown and click, dropping the user's explicit Run.
      onMouseDown: (event: MouseEvent<HTMLButtonElement>) => { if (draft) event.preventDefault(); },
      onClick: async () => {
        if (!draft) run();
        else if (await commit()) run(latest.current);
      },
    };
  }
  return { select, field, action, draftPath: draft?.path };
}

export async function decodeImage(path: string) {
  const bytes = await invoke<string>("read_file_base64", { path });
  const ext = path.split(".").pop()!.toLowerCase();
  const type = ext === "jpg" ? "jpeg" : ext === "tif" ? "tiff" : ext;
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(Error("The image could not be decoded."));
    image.src = `data:image/${type};base64,${bytes}`;
  });
  return image;
}
