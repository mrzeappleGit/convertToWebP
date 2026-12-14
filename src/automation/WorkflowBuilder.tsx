import { useEffect, useState } from "react";
import { pickFolder, ToolPanel } from "../components/ToolPanel";
import { invoke } from "../invoke";
import { useGuard, usePending, useWorkspace, useWorkStatus } from "../workspace/session";
import { blank, copyPath, isLinear, listWorkflows, saveWorkflow, validate, type Graph, type Workflow } from "./graph";
import { Advanced } from "./Advanced";
import { Outline, type EditorProps } from "./NodeList";
import { actions, label, type NodeSpec } from "./actions";
import { listKits, type BrandSnapshot } from "./brand";
import { deleteRecord } from "./library";
import { previewRun, runWorkflow, type RunPreview } from "./runner";
import { ModelStatus, StepSettings, Steps } from "./Steps";
import { instantiate, templateNames, templates } from "./templates";

const fresh = (): Workflow => ({ name: "", graph: blank() });
const grow = { minWidth: 0, flex: "1 1 180px" };

function LogoKit({ id, choose }: { id: string; choose(id: string): void }) {
  const [kits, setKits] = useState<BrandSnapshot[]>([]);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    void listKits().then(list => {
      if (active) { setKits(list.filter(k => k.logo)); setError(""); }
    }, e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [refresh]);
  const kit = kits.find(k => k.id === id);
  return <>
    <div className="tool-row">
      <label style={grow}>Brand kit
        <select className="wwk-input" style={{ width: "100%" }} value={id} onChange={e => choose(e.target.value)}>
          <option value="">Choose a kit with a logo</option>
          {id && !kit && <option value={id}>Kit unavailable</option>}
          {kits.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
        </select>
      </label>
      <button className="wwk-btn sm" onClick={() => setRefresh(refresh + 1)}>Refresh assets</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <p className="tool-note">{kit?.logo?.path ?? "Add a logo in Brand Kits, then refresh assets."}</p>
  </>;
}

// Keep the branch outline read-only. These fields edit the same nodes as
// Advanced and use the same history, validation and preview invalidation.
function RunSettings({ graph, change, task, previewed }: EditorProps & { previewed: boolean }) {
  const logos = graph.nodes.filter((node): node is NodeSpec<"watermark"> =>
    node.kind === "watermark" && node.settings.useLogo);
  const kits = [...new Set(logos.map(n => n.settings.kitId))];
  return <section className="tool-section" aria-label="Run settings">
    <h2>Run settings</h2>
    {kits.length === 1 && <LogoKit id={kits[0]} choose={kitId => change({ ...graph, nodes: graph.nodes.map(n =>
      n.kind === "watermark" && n.settings.useLogo ? { ...n, settings: { ...n.settings, kitId } } : n) })} />}
    {kits.length > 1 && <p className="tool-note">Edit individual logo choices in Advanced.</p>}
    {graph.nodes.map(node => {
      if (node.kind === "captions" || node.kind === "background") return <div key={node.id}>
        <p className="tool-note">{actions[node.kind].hint}</p>
        {!previewed && <ModelStatus kind={node.kind} />}
      </div>;
      if (!["frame", "export", "metadata", "trim"].includes(node.kind)) return null;
      return <div key={node.id} role="group" aria-label={label(node)}>
        <strong>{label(node)}</strong>
        {node.kind === "metadata" && <p className="tool-note">{actions.metadata.hint} Files requiring
          re-encoding are skipped unless you allow it.</p>}
        <StepSettings node={node} task={task} change={next =>
          change({ ...graph, nodes: graph.nodes.map(n => n.id === node.id ? next : n) })} />
      </div>;
    })}
  </section>;
}

export function WorkflowBuilder() {
  const { quick } = useWorkspace();
  // Only an approved Quick Action replaces the editor. Switching tabs or
  // staging an unrelated preset preserves all draft, history and input state.
  return <WorkflowEditor key={quick.workflow?.key} initial={quick.workflow?.initial} />;
}

function WorkflowEditor({ initial }: { initial?: Workflow }) {
  const guard = useGuard();
  const { dispatch } = useWorkspace();
  const [busy, track] = usePending();
  const [saved, setSaved] = useState<Workflow[]>([]);
  const [draft, setDraft] = useState(() => initial ?? fresh());
  const [baseline, setBaseline] = useState(draft);
  const [history, setHistory] = useState<Workflow[]>([]);
  const [paths, setPaths] = useState<string[]>([]);
  const [preview, setPreview] = useState<RunPreview>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [runMessage, setRunMessage] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [template, setTemplate] = useState(templates()[0]);
  const [setup, setSetup] = useState(!!initial);
  const [skips, setSkips] = useState<string[]>([]);
  const { graph, name } = draft;
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const issues = validate(graph);
  const linear = isLinear(graph);
  const includeUnsupported = graph.nodes.some(n => n.kind === "condition" && n.settings.fact === "type")
    && graph.nodes.some(n => n.kind === "skip");
  const selected = saved.find(item => item.graph.id === graph.id);
  useWorkStatus("Workflow Builder", busy, dirty);

  useEffect(() => {
    let active = true;
    void track(listWorkflows()).then(list => { if (active) setSaved(list); }, e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [track]);

  function clear() {
    setSkips([]);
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
    setSetup(validate(next.graph).length > 0);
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

  async function startTemplate() {
    if (!await guard("replace", "Workflow Builder")) return;
    const base = templateNames[template.id];
    let title = base;
    let number = 2;
    while (saved.some(w => w.name.toLowerCase() === title.toLowerCase())) title = base + " " + number++;
    reset({ name: title, graph: instantiate(template) });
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
    const files = await invoke<string[]>("workflow_files", { folder: dir, includeUnsupported });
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
      setSkips(preview.items.filter(i => i.skipped).map(i => i.path));
      setRunMessage(ids.length ? "Workflow queued." : "All files skipped.");
    } catch (e) { setError(String(e)); }
  }

  return <ToolPanel title="Workflow Builder" busy={busy}
    description="Build a sequence, preview the filenames, then run it locally. Saved workflows exclude input files.">
    <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: "grid", gap: 12 }}>
      <div className="tool-row">
        <select aria-label="Workflow template" className="wwk-input" style={grow} value={template.id}
          onChange={e => setTemplate(templates().find(t => t.id === e.target.value)!)}>
          {templates().map(t => <option key={t.id} value={t.id}>{templateNames[t.id]}</option>)}
        </select>
        <button className="wwk-btn" onClick={() => void startTemplate()}>Use template</button>
      </div>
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
        {includeUnsupported && <p className="tool-note">Choosing a folder includes all top-level files.
          Route unsupported file types to Skip or they can block preview.</p>}
        {!paths.length ? <p className="tool-note">Select one or more files, or the top level of a folder.</p> :
          <details open={paths.length <= 3}>
            <summary>{paths.length} selected</summary>
            {paths.map(path => <p className="tool-note" key={path}>{path}</p>)}
          </details>}
      </section>
      {!advanced && !linear && <>
        <button className="wwk-btn" aria-expanded={setup} onClick={() => setSetup(!setup)}>
          {setup ? "Hide run settings" : "Show run settings"}
        </button>
        {setup && <RunSettings {...editor} previewed={!!preview} />}
      </>}
      <div className="tool-row" role="group" aria-label="Workflow editor">
        <button className={"wwk-btn" + (!advanced ? " primary" : "")} aria-pressed={!advanced} onClick={() => setAdvanced(false)}>Steps</button>
        <button className={"wwk-btn" + (advanced ? " primary" : "")} aria-pressed={advanced} onClick={() => setAdvanced(true)}>Advanced</button>
      </div>
      {advanced ? <Advanced {...editor} /> : linear ? <Steps {...editor} /> :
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
        {skips.map((path, i) => <p className="tool-note" key={i}>Skipped · {path}</p>)}
      </section>
    </fieldset>
  </ToolPanel>;
}
