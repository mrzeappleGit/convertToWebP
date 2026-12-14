import { useContext, useLayoutEffect, useMemo, useRef, useState, type PropsWithChildren } from "react";
import { compatible, tools, type Input, type ToolId } from "./catalog";
import { Inputs, inspect, type Loader, type Registration } from "./inputs";
import { remember } from "./preferences";
import { useGuard, useWorkspace } from "./session";
import { ColorTransfer } from "./colorTransfer";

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

    async function open(id: ToolId, input: Input, focus = true, onInspectionFailure?: () => void) {
      setError("");
      if (!compatible(input).some(tool => tool.id === id)) {
        onInspectionFailure?.();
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
        if (e && typeof e === "object" && "name" in e && e.name === "AbortError") return false;
        setError(`Could not open ${input.path}. ${String(e)}`);
        return false;
      } finally {
        waiting.current.delete(id);
        setTransferring(id, false);
      }
    }

    return {
      open,
      async local(id, source, expected, onInspectionFailure) {
        // Lock the native picker/inspection separately. Canceling a dialog
        // never asks to discard edits, and the guard won't block its own read.
        if (!claimTransfer(id)) return false;
        let input: Input | null;
        try {
          input = await inspect(source, expected);
        } catch (e) {
          onInspectionFailure?.();
          setError(String(e));
          return false;
        } finally {
          setTransferring(id, false);
        }
        return input ? open(id, input, false, onInspectionFailure) : false;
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

export function LoadFailure({ id, error }: { id: ToolId; error: unknown }) {
  const api = useContext(Inputs);
  const colors = useContext(ColorTransfer);
  useLayoutEffect(() => { if (id === "contrast") return colors?.failed(); }, [id, colors]);
  useLayoutEffect(() => api?.failed(id, error), [api, error, id]);
  return <p role="alert">Could not load this tool. {String(error)}</p>;
}
