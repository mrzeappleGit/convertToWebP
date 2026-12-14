import { useEffect, useState } from "react";
import { pickFolder, ToolPanel } from "../components/ToolPanel";
import { invoke } from "../invoke";
import { useGuard, usePending, useWorkspace, useWorkStatus } from "../workspace/session";
import { blank, copyPath, isLinear, listWorkflows, saveWorkflow, validate, type Graph, type Workflow } from "./graph";
import { Advanced } from "./Advanced";
import { Outline } from "./NodeList";
import { deleteRecord } from "./library";
import { previewRun, runWorkflow, type RunPreview } from "./runner";
import { Steps } from "./Steps";

const fresh = (): Workflow => ({ name: "", graph: blank() });
const grow = { minWidth: 0, flex: "1 1 180px" };

export function WorkflowBuilder() {
  const guard = useGuard();
  const { dispatch } = useWorkspace();
  const [busy, track] = usePending();
  const [saved, setSaved] = useState<Workflow[]>([]);
  const [draft, setDraft] = useState(fresh);
  const [baseline, setBaseline] = useState(draft);
  const [history, setHistory] = useState<Workflow[]>([]);
  const [paths, setPaths] = useState<string[]>([]);
  const [preview, setPreview] = useState<RunPreview>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [runMessage, setRunMessage] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const { graph, name } = draft;
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const issues = validate(graph);
  const selected = saved.find(item => item.graph.id === graph.id);
  useWorkStatus("Workflow Builder", busy, dirty);

  useEffect(() => {
    let active = true;
    void track(listWorkflows()).then(list => { if (active) setSaved(list); }, e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [track]);

  function clear() {
    setPreview(undefined);
    setError("");
    setMessage("");
    setRunMessage("");
    setDeleting(false);
  }

  function task(operation: () => Promise<void>) {
    setError("");
    setMessage("");
    setRunMessage("");
    setDeleting(false);
    void track(operation()).catch(e => setError(String(e)));
  }

  function edit(next: Workflow) {
    clear();
    setHistory([...history.slice(-99), draft]);
    setDraft(next);
  }

  function reset(next: Workflow) {
    clear();
    setAdvanced(false);
    setHistory([]);
    setDraft(next);
    setBaseline(next);
    setPaths([]);
  }

  async function open(id: string) {
    if (!await guard("replace", "Workflow Builder")) return;
    const item = saved.find(w => w.graph.id === id);
    reset(item ? structuredClone(item) : fresh());
  }

  async function save(copy: boolean, original = graph) {
    const id = copy ? crypto.randomUUID() : original.id;
    const exists = (title: string) => saved.some(item => item.graph.id !== id && item.name.toLowerCase() === title.toLowerCase());
    let title = name.trim();
    if (copy) {
      const base = (title || "Workflow").slice(0, 85) + " copy";
      title = base;
      let n = 2;
      while (exists(title)) title = base + " " + n++;
    }
    if (exists(title)) throw Error("That workflow name is already in use.");
    const next = { name: title, graph: { ...original, id } };
    await saveWorkflow(title, next.graph);
    clear();
    setDraft(next);
    setBaseline(next);
    if (copy) setHistory([]);
    setSaved(await listWorkflows());
    setMessage(copy ? "Duplicate saved." : "Workflow saved.");
  }

  async function copyRoute(ids: string[]) {
    if (dirty && !await guard("replace", "Workflow Builder")) return;
    task(() => save(true, copyPath(graph, ids)));
  }

  const editor = { graph, change: (next: Graph) => edit({ name, graph: next }), task };

  async function remove() {
    if (!await guard("replace", "Workflow Builder")) return;
    task(async () => {
      await deleteRecord("workflows", graph.id);
      reset(fresh());
      setSaved(saved.filter(item => item.graph.id !== graph.id));
      setMessage("Workflow deleted.");
    });
  }

  async function choose(folder: boolean) {
    const dir = folder ? await pickFolder("Choose top-level inputs") : null;
    if (folder && !dir) return;
    const files = await invoke<string[]>("workflow_files", { folder: dir });
    if (files?.length) {
      clear();
      setPaths(files);
    }
  }

  function run() {
    if (!preview) return;
    try {
      const ids = runWorkflow(preview);
      clear();
      setRunMessage(ids.length ? "Workflow queued." : "All files skipped.");
    } catch (e) { setError(String(e)); }
  }

  return <ToolPanel title="Workflow Builder" busy={busy}
    description="Build a sequence, preview the filenames, then run it locally. Saved workflows exclude input files.">
    <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: "grid", gap: 12 }}>
      <div className="tool-row">
        <select aria-label="Saved workflows" className="wwk-input" style={grow} value={selected?.graph.id ?? ""}
          onChange={e => void open(e.target.value)}>
          <option value="">New workflow</option>
          {saved.map(item => <option key={item.graph.id} value={item.graph.id}>{item.name}</option>)}
        </select>
        <button className="wwk-btn" onClick={() => void open("")}>New</button>
        <button className="wwk-btn" onClick={() => task(() => save(true))}>Duplicate</button>
        {selected && (deleting ? <>
          <button className="wwk-btn" onClick={() => void remove()}>Confirm delete</button>
          <button className="wwk-btn" onClick={() => setDeleting(false)}>Cancel delete</button>
        </> : <button className="wwk-btn" onClick={() => setDeleting(true)}>Delete</button>)}
      </div>
      <div className="tool-row">
        <input className="wwk-input" aria-label="Workflow name" placeholder="Workflow name" style={grow}
          maxLength={100} value={name} onChange={e => edit({ name: e.target.value, graph })} />
        {dirty && <span className="tool-note">Unsaved changes</span>}
        <button className="wwk-btn" disabled={!history.length} onClick={() => {
          clear();
          setDraft(history.at(-1)!);
          setHistory(history.slice(0, -1));
        }}>Undo</button>
        <button className="wwk-btn" disabled={!name.trim()} onClick={() => task(() => save(false))}>Save</button>
      </div>
      {message && <p role="status">{message}</p>}
      <section className="tool-section">
        <div className="tool-row">
          <h2>Input</h2>
          <button className="wwk-btn" onClick={() => task(() => choose(false))}>Choose files</button>
          <button className="wwk-btn" onClick={() => task(() => choose(true))}>Choose folder</button>
          {!!paths.length && <button className="wwk-btn sm" onClick={() => { clear(); setPaths([]); }}>Clear</button>}
        </div>
        {!paths.length ? <p className="tool-note">Select one or more files, or the top level of a folder.</p> :
          <details open={paths.length <= 3}>
            <summary>{paths.length} selected</summary>
            {paths.map(path => <p className="tool-note" key={path}>{path}</p>)}
          </details>}
      </section>
      <div className="tool-row" role="group" aria-label="Workflow editor">
        <button className={"wwk-btn" + (!advanced ? " primary" : "")} aria-pressed={!advanced} onClick={() => setAdvanced(false)}>Steps</button>
        <button className={"wwk-btn" + (advanced ? " primary" : "")} aria-pressed={advanced} onClick={() => setAdvanced(true)}>Advanced</button>
      </div>
      {advanced ? <Advanced {...editor} /> : isLinear(graph) ? <Steps {...editor} /> :
        <Outline graph={graph} copy={ids => void copyRoute(ids)} />}
      <section className="tool-section">
        {issues.map(issue => <p className="tool-note" key={issue.node ?? "graph"}>{issue.message}</p>)}
        {error && <p role="alert">{error}</p>}
        {!preview ? <div className="tool-row">
          <button className="wwk-btn primary" disabled={!paths.length} onClick={() => task(async () => {
            setPreview(await previewRun(graph, paths, name.trim() || "Workflow"));
          })}>Preview run</button>
          <button className="wwk-btn" onClick={() => dispatch({ page: "Queue" })}>View queue</button>
        </div> : <>
          <h2>Run preview</h2>
          <p className="tool-note">New collisions will be numbered. The queue shows the final paths.</p>
          {preview.brands.map((kit, i) => <p className="tool-note" key={i}>
            Brand kit · {kit.name}{kit.logo && " · " + kit.logo.path}
          </p>)}
          {preview.items.map((item, i) => <div key={i} style={{ userSelect: "text" }}>
            <p className="tool-note">{item.path} → {item.branch}</p>
            {item.estimate && <p className="tool-note">Estimate · {item.estimate}</p>}
            <strong>{item.target}</strong>
          </div>)}
          <div className="tool-row">
            <button className="wwk-btn primary" onClick={run}>Run</button>
            <button className="wwk-btn" onClick={clear}>Cancel</button>
          </div>
        </>}
        {runMessage && <p role="status">{runMessage}</p>}
      </section>
    </fieldset>
  </ToolPanel>;
}
