import { createContext, useContext, useRef, useState, type PropsWithChildren } from "react";
import { invoke } from "../invoke";
import { compatible, type Input, type Tool, type ToolId } from "./catalog";
import { Icon } from "./Dashboard";
import { useOpenInput } from "./inputs";
import { Modal, useWorkspace } from "./session";
import { ToolSummary } from "./ToolSearch";

type Actions = {
  choose(paths: string[], exclude?: ToolId): Promise<void>;
  browse(): void;
  reopen(path: string, id: ToolId): void;
};
type Step =
  | { kind: "browse" }
  | { kind: "pending" }
  | { kind: "choose"; input: Input; destinations: Tool[] }
  | { kind: "error"; message: string; recent?: string };

const Chooser = createContext<Actions | null>(null);
export function useInputActions() { return useContext(Chooser); }
export function useChooseInput(): Actions["choose"] {
  const actions = useInputActions();
  return actions?.choose ?? (async () => { throw Error("Opening files requires InputChooserProvider"); });
}

export function InputChooserProvider({ children }: PropsWithChildren) {
  const open = useOpenInput();
  const { setPrefs, canStartEntry, prompting, installing } = useWorkspace();
  const [step, setStep] = useState<Step | null>(null);
  const request = useRef(0);

  function dismiss() {
    // A canceled picker or inspection may resolve after the next request.
    request.current++;
    setStep(null);
  }

  async function inspect(source: string | (() => Promise<string | null>), exclude?: ToolId, reopen?: ToolId) {
    const current = ++request.current;
    setStep({ kind: "pending" });
    let path: string | null = null;
    try {
      path = typeof source === "string" ? source : await source();
      if (current !== request.current) return;
      if (!path) return dismiss();
      const input = await invoke<Input>("inspect_input", { path });
      if (current !== request.current) return;
      if (!input) throw Error("Check that the file or folder still exists and is readable.");
      if (reopen) {
        dismiss();
        await open(reopen, input);
        return;
      }
      const destinations = compatible(input, exclude);
      if (!destinations.length) throw Error("No other tools support this input.");
      setStep({ kind: "choose", input, destinations });
    } catch (error) {
      if (current !== request.current) return;
      const message = path ? `Could not open ${path}.` : "Could not open the picker.";
      setStep({ kind: "error", message: `${message} ${String(error)}`, recent: reopen && path ? path : undefined });
    }
  }

  const actions: Actions = {
    browse() { if (canStartEntry()) setStep({ kind: "browse" }); },
    reopen(path, id) { if (canStartEntry()) void inspect(path, undefined, id); },
    async choose(paths, exclude) {
      if (!canStartEntry()) return;
      if (paths.length !== 1) {
        setStep({ kind: "error", message: "Choose one file at a time, or drop a folder for a batch." });
        return;
      }
      await inspect(paths[0], exclude);
    },
  };

  const title = step?.kind === "browse" ? "Browse" : step?.kind === "pending" ? "Opening…"
    : step?.kind === "error" ? "Unable to open input" : "Choose a tool";
  return (
    <Chooser.Provider value={actions}>
      {children}
      {/* Native quit can interrupt inspection. Resume only after its warning closes. */}
      {step && !prompting && !installing && (
        <Modal key={step.kind} className="ws-chooser" aria-labelledby="chooser-title"
          aria-describedby={step.kind === "choose" ? "chooser-name" : undefined} onDismiss={dismiss}>
          <div className="wwk-dialog-head">
            <h2 id="chooser-title">{title}</h2>
            {step.kind === "choose" && <span id="chooser-name" title={step.input.path}>
              {step.input.path.split(/[\\/]/).pop() || step.input.path}
            </span>}
          </div>
          {step.kind === "browse" && <div className="ws-options">
            <button className="ws-option" onClick={() => void inspect(() =>
              invoke("pick_file", { title: "Select file", filters: [] }))}>
              <span className="ws-icon"><Icon name="file" /></span> File
            </button>
            <button className="ws-option" onClick={() => void inspect(() =>
              invoke("pick_folder", { title: "Select folder" }))}>
              <span className="ws-icon"><Icon name="Files & PDFs" /></span> Folder
            </button>
          </div>}
          {step.kind === "choose" && <div className="ws-options">
            {step.destinations.map(tool => (
              <button key={tool.id} className="ws-option" aria-label={tool.name}
                onClick={() => { dismiss(); void open(tool.id, step.input); }}>
                <ToolSummary tool={tool} /><Icon name="next" />
              </button>
            ))}
          </div>}
          {step.kind === "error" && <p className="wwk-dialog-body" role="alert">{step.message}</p>}
          <div className="wwk-dialog-foot">
            <button className="wwk-btn" onClick={dismiss}>{step.kind === "error" ? "Dismiss" : "Cancel"}</button>
            {step.kind === "error" && step.recent &&
              <button className="wwk-btn" onClick={() => {
                setPrefs(prev => ({ ...prev, recent: prev.recent.filter(item => item.path !== step.recent) }));
                dismiss();
              }}>Remove from recent files</button>}
          </div>
        </Modal>
      )}
    </Chooser.Provider>
  );
}
