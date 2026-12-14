import { useEffect, useState, useSyncExternalStore } from "react";
import { pickFolder, ToolPanel } from "../components/ToolPanel";
import { usePending, useWorkspace, useWorkStatus } from "../workspace/session";
import { label } from "./actions";
import { listWorkflows, type Workflow } from "./graph";
import { disableWatch, enableWatch, getWatches, pauseWatch, previewWatch, runReplacement,
  subscribeWatches, type WatchPreview } from "./watch";

const empty = { id: "", input: "", types: "png,jpg,jpeg,webp", workflow: "" };
const grow = { minWidth: 0, flex: "1 1 200px" };
const wide = { width: "100%", minWidth: 0 };

export function WatchFolders() {
  const watches = useSyncExternalStore(subscribeWatches, getWatches);
  const { tabs, dispatch } = useWorkspace();
  const [draft, setDraft] = useState(empty);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [preview, setPreview] = useState<WatchPreview>();
  const [error, setError] = useState("");
  const [busy, track] = usePending();
  useWorkStatus("Watch Folders", busy, false);
  const active = !tabs.active && tabs.page === "Watch Folders";
  useEffect(() => {
    let current = true;
    void listWorkflows().then(list => { if (current) setWorkflows(list); },
      error => { if (current) setError(String(error)); });
    return () => { current = false; };
  }, [active]);

  function change(fields: Partial<typeof empty>) {
    setDraft({ ...draft, ...fields });
    setPreview(undefined);
    setError("");
  }
  function perform(action: () => Promise<unknown>) {
    setError("");
    void track(action()).catch(error => setError(String(error)));
  }

  return <ToolPanel title="Watch Folders" error={error} busy={busy}
    description="While CipherLoom is open, run a saved workflow on new filenames in one folder. Existing names are ignored on launch, enable and resume. Subfolders, links and temporary files are excluded.">
    {watches.map(watch => <section className="tool-section" key={watch.id}>
      <div className="tool-row">
        <h2>{watch.name}</h2>
        <strong role="status">{watch.paused ? "Paused" : "Active"}</strong>
        <button className="wwk-btn sm" disabled={busy} onClick={() => perform(() => pauseWatch(watch.id, !watch.paused))}>
          {watch.paused ? "Resume" : "Pause"}
        </button>
        <button className="wwk-btn sm" disabled={busy} onClick={() => change({ id: watch.id, input: watch.input,
          types: watch.types.join(","), workflow: watch.graph.id })}>Edit</button>
        <button className="wwk-btn sm" disabled={busy} title="Remove this watch. Queued jobs stay in Queue."
          onClick={() => perform(async () => {
            await disableWatch(watch.id);
            if (draft.id === watch.id) change(empty);
          })}>Disable</button>
      </div>
      <p>{watch.input} · {watch.types.join(", ")}</p>
      {watch.graph.nodes.map(node => node.kind === "export" &&
        <p key={node.id} className="tool-note">{node.settings.name} → {node.settings.folder}</p>)}
      {watch.reason && <p role="alert">{watch.reason}</p>}
      {watch.skips.map(({ stamp, reason }) => <div className="tool-row" key={stamp.path}>
        <span>Skipped · {stamp.path.split(/[\\/]/).pop()} · {reason}</span>
        <button className="wwk-btn sm" disabled={busy || watch.paused}
          onClick={() => perform(() => runReplacement(watch.id, stamp))}>Run manually</button>
      </div>)}
    </section>)}
    <section className="tool-section">
      <div className="tool-row">
        <h2>{draft.id ? "Edit watch" : "New watch"}</h2>
        {draft.id && <button className="wwk-btn sm" disabled={busy} onClick={() => change(empty)}>Cancel edit</button>}
      </div>
      <div className="tool-row" style={{ alignItems: "end" }}>
        <label style={grow}>Source folder
          <input className="wwk-input" style={wide} disabled={busy} value={draft.input}
            onChange={e => change({ input: e.target.value })} />
        </label>
        <button className="wwk-btn" disabled={busy} onClick={() => perform(async () => {
          const input = await pickFolder("Choose a folder to watch");
          if (input) change({ input });
        })}>Browse</button>
      </div>
      <div className="tool-row">
        <label style={grow}>Saved workflow
          <select className="wwk-input" style={wide} disabled={busy} value={draft.workflow}
            onChange={e => change({ workflow: e.target.value })}>
            <option value="">Choose a workflow</option>
            {workflows.map(({ name, graph }) => <option key={graph.id} value={graph.id}>{name}</option>)}
          </select>
        </label>
        <label style={grow}>File types
          <input className="wwk-input" style={wide} disabled={busy} value={draft.types}
            onChange={e => change({ types: e.target.value })} />
        </label>
      </div>
      <p className="tool-note">Use comma-separated extensions such as png,jpg or mp4,mov. Set export folders in Workflow Builder. Changes to workflows and kits take effect only after you preview and apply them here.</p>
      <div className="tool-row">
        <button className="wwk-btn" disabled={busy || !draft.input || !draft.workflow || !draft.types}
          onClick={() => perform(async () => {
            setPreview(undefined);
            setPreview(await previewWatch({ ...draft, types: draft.types.split(",") }));
          })}>Dry run</button>
        <button className="wwk-btn sm" onClick={() => dispatch({ page: "Workflow Builder" })}>Open Workflow Builder</button>
        <button className="wwk-btn sm" onClick={() => dispatch({ page: "Queue" })}>View queue</button>
      </div>
      {preview && <>
        <h2>{preview.name} · {preview.count} existing names excluded</h2>
        <p className="tool-note">{preview.graph.nodes.map(label).join(" · ")}</p>
        {preview.brands.map(kit => <p key={kit.id}>{kit.name} · {kit.logo?.path ?? "No logo"}</p>)}
        <p>Example destinations · Actual names and conditions depend on each file.</p>
        {preview.items.map((item, i) => <p key={i} className="tool-note">{item.path} · {item.branch} → {item.target}
          {item.estimate && " · " + item.estimate}</p>)}
        <div className="tool-row">
          <button className="wwk-btn primary" disabled={busy} onClick={() => perform(async () => {
            setPreview(undefined);
            await enableWatch(preview);
            change(empty);
          })}>{draft.id ? "Apply changes" : "Enable watch"}</button>
        </div>
      </>}
    </section>
  </ToolPanel>;
}
