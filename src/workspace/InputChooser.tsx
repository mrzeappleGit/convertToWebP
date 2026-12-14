import { useRef, useState, type PropsWithChildren } from "react";
import { invoke } from "../invoke";
import { compatible, type Input, type Tool, type ToolId } from "./catalog";
import { Chooser, type Actions } from "./chooser";
import { Icon } from "./Dashboard";
import { useOpenInput } from "./inputs";
import { Modal } from "./SessionProvider";
import { useDismissOnGoTo, useWorkspace } from "./session";
import { ToolSummary } from "./ToolSearch";

type Target = { id: ToolId; expected?: Input["kind"] };
type Step =
  | { kind: "browse" }
  | { kind: "pending" }
  | { kind: "retry"; path: string; target: Target }
  | { kind: "choose"; input: Input; destinations: Tool[] }
  | { kind: "error"; message: string; recent?: string };

export function InputChooserProvider({ children }: PropsWithChildren) {
  const open = useOpenInput();
  const { setPrefs, canStartEntry, prompting, isPrompting, installing } = useWorkspace();
  const [step, setStep] = useState<Step | null>(null);
  const request = useRef(0);

  function dismiss() {
    // A canceled picker or inspection may resolve after the next request.
    request.current++;
    setStep(null);
  }

  useDismissOnGoTo(dismiss);

  async function inspect(source: string | (() => Promise<string | null>), exclude?: ToolId, target?: Target) {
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
      if (target) {
        if (target.expected && input.kind !== target.expected) {
          throw Error("The file or folder changed while you were choosing a tool. Select it again.");
        }
        if (isPrompting()) {
          setStep({ kind: "retry", path, target });
          return;
        }
        dismiss();
        await open(target.id, input);
        return;
      }
      const destinations = compatible(input, exclude);
      if (!destinations.length) throw Error("No other tools support this input.");
      setStep({ kind: "choose", input, destinations });
    } catch (error) {
      if (current !== request.current) return;
      const message = path ? `Could not open ${path}.` : "Could not open the picker.";
      setStep({ kind: "error", message: `${message} ${String(error)}`, recent: target && !target.expected && path ? path : undefined });
    }
  }

  const actions: Actions = {
    browse() { if (canStartEntry()) setStep({ kind: "browse" }); },
    reopen(path, id) { if (canStartEntry()) void inspect(path, undefined, { id }); },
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
    : step?.kind === "retry" ? "Opening paused" : step?.kind === "error" ? "Unable to open input" : "Choose a tool";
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
                onClick={() => void inspect(step.input.path, undefined, { id: tool.id, expected: step.input.kind })}>
                <ToolSummary tool={tool} /><Icon name="next" />
              </button>
            ))}
          </div>}
          {step.kind === "error" && <p className="wwk-dialog-body" role="alert">{step.message}</p>}
          {step.kind === "retry" && <p className="wwk-dialog-body">Retry opening {step.path}?</p>}
          <div className="wwk-dialog-foot">
            <button className="wwk-btn" onClick={dismiss}>{step.kind === "error" ? "Dismiss" : "Cancel"}</button>
            {step.kind === "retry" &&
              <button className="wwk-btn" onClick={() => void inspect(step.path, undefined, step.target)}>Retry</button>}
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
