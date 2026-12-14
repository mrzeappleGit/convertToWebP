import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState,
  type ChangeEvent, type KeyboardEvent, type MouseEvent } from "react";
import { invoke } from "../invoke";
import type { Input, ToolId } from "./catalog";
import { useTool } from "./session";

export type Loader = (input: Input) => Promise<void>;
type LocalSource = string | (() => Promise<string | null>);
type OpenInput = (id: ToolId, input: Input) => Promise<boolean>;
export type Registration = {
  open: OpenInput;
  local: (id: ToolId, source: LocalSource, expected?: Input["kind"], onInspectionFailure?: () => void) => Promise<boolean>;
  register: (id: ToolId, load: Loader) => () => void;
  failed: (id: ToolId, error: unknown) => () => void;
};
export const Inputs = createContext<Registration | null>(null);

export async function inspect(source: LocalSource, expected?: Input["kind"]) {
  const path = typeof source === "string" ? source : await source();
  if (!path) return null;
  const input = await invoke<Input>("inspect_input", { path });
  if (!input) throw Error(`Could not inspect ${path}.`);
  if (expected && input.kind !== expected) {
    throw Error(expected === "file" ? "Choose a single file in this field." : "Choose a folder in this field.");
  }
  return input;
}

export function useOpenInput(): OpenInput {
  const api = useContext(Inputs);
  if (!api) throw Error("Opening inputs requires InputProvider");
  return api.open;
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

  return useCallback(async (
    source: LocalSource, expected?: Input["kind"], onInspectionFailure?: () => void,
  ): Promise<boolean> => {
    if (api && id) return api.local(id, source, expected, onInspectionFailure);
    // Standalone tools have no workspace or history.
    let input: Input | null;
    try {
      input = await inspect(source, expected);
    } catch (e) {
      onInspectionFailure?.();
      console.error(e);
      return false;
    }
    try {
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

  // Keep focus until click. A blur-triggered transfer would make the pane
  // inert between mousedown and click, dropping the user's explicit Run.
  function keepFocus(event: MouseEvent<HTMLButtonElement>) {
    if (draft) event.preventDefault();
  }

  async function run(action: (input?: Input) => void) {
    if (!draft) action();
    else if (await commit()) action(latest.current);
  }
  return { select, field, keepFocus, run, draftPath: draft?.path };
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
