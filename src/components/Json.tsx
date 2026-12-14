import { Presets } from "../automation/Presets";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { invoke } from "../invoke";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { checkJson, needsJsonWorker, type JsonFormatResult } from "./jsonFormat";
import { copyText, pickFile, savePath, ToolPanel } from "./ToolPanel";

type Draft = { input: string; indent: string; revision: number };

export function Json() {
  const [draft, setDraft] = useState<Draft>({ input: "", indent: "  ", revision: 0 });
  const [workerResult, setWorkerResult] = useState<{ draft: Draft; result: JsonFormatResult }>();
  const [cleanRevision, setCleanRevision] = useState(0);
  const [source, setSource] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [pending, track] = usePending();
  const revision = useRef(0);
  const validationId = useId();
  const large = useMemo(() => needsJsonWorker(draft.input), [draft.input]);
  const smallResult = useMemo(
    () => !large && draft.input ? checkJson(draft.input, draft.indent) : undefined,
    [draft, large],
  );
  const result = large && workerResult?.draft === draft ? workerResult.result : smallResult;
  const output = result && "output" in result ? result.output : undefined;
  const invalid = result && "error" in result ? result.error : undefined;
  const syntaxError = result && "error" in result && result.syntaxError;
  const busy = pending || (large && !result);
  useToolStatus(busy, draft.revision !== cleanRevision);

  useEffect(() => {
    if (!large) return;
    let worker: Worker | undefined;
    let active = true;
    function complete(result: JsonFormatResult) {
      if (active) setWorkerResult({ draft, result });
      worker?.terminate();
    }
    try {
      worker = new Worker(new URL("./jsonFormat.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<JsonFormatResult>) => complete(event.data);
      const failed = () => complete({ error: "Could not format this JSON draft." });
      worker.onerror = failed;
      worker.onmessageerror = failed;
      worker.postMessage({ input: draft.input, indent: draft.indent });
    } catch {
      complete({ error: "Could not start the JSON formatter." });
    }
    return () => {
      active = false;
      worker?.terminate();
    };
  }, [draft, large]);

  function resetActions() {
    setSaved(undefined);
    setCopied(false);
    setError("");
  }

  function update(input: string, indent: string, clean = false) {
    resetActions();
    setWorkerResult(undefined);
    const current = ++revision.current;
    setDraft({ input, indent, revision: current });
    if (clean) setCleanRevision(current);
  }

  const select = useInputLoader(async ({ path }) => {
    resetActions();
    const input = await track(invoke<string>("read_json", { path }));
    update(input, draft.indent, true);
    setSource(path);
  });

  async function copy() {
    if (output === undefined) return;
    const current = draft.revision;
    setCopied(false);
    setError("");
    try {
      await track(copyText(output));
      if (revision.current !== current) return;
      setCopied(true);
      setCleanRevision(current);
    } catch (error) {
      if (revision.current !== current) return;
      resetActions();
      setError(String(error));
    }
  }

  async function save() {
    if (output === undefined) return;
    const current = draft.revision;
    await track((async () => {
      try {
        const path = await savePath("formatted.json", "json");
        if (!path || revision.current !== current) return;
        resetActions();
        const actual = await invoke<string>("save_text", { path, content: output });
        if (revision.current !== current) return;
        setSaved(actual);
        setCleanRevision(current);
      } catch (error) {
        if (revision.current !== current) return;
        resetActions();
        setError(String(error));
      }
    })());
  }

  return (
    <ToolPanel
      presets={<Presets tool="json" disabled={busy} draft={{ indent: draft.indent }}
        apply={o => {
          update(draft.input, o.indent, !draft.input && draft.revision === cleanRevision);
        }} />}
      title="JSON Formatter" busy={busy} error={error}>
      <section className="tool-section">
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy}
            onClick={() => void select(() => pickFile("Open JSON", "JSON", ["json"]), "file", resetActions)}>
            Open JSON
          </button>
          {source && <span className="tool-note" title={source}>{source.split(/[\\/]/).pop()}</span>}
          <label className="tool-row">
            Indentation
            <select className="wwk-input" value={draft.indent}
              onChange={event => update(draft.input, event.target.value, !draft.input && draft.revision === cleanRevision)}>
              <option value="  ">2 spaces</option>
              <option value="    ">4 spaces</option>
              <option value={"\t"}>Tabs</option>
              <option value="">Minify</option>
            </select>
          </label>
        </div>
        <div className="tool-grid">
          <label>
            JSON input
            <textarea className="wwk-textarea mono developer-textarea"
              rows={8} value={draft.input} spellCheck={false} aria-invalid={!!syntaxError}
              aria-describedby={invalid ? validationId : undefined}
              onChange={event => update(event.target.value, draft.indent)} />
          </label>
          <label>
            Formatted JSON
            <textarea className="wwk-textarea mono developer-textarea"
              rows={8} value={output ?? ""} readOnly />
          </label>
        </div>
        {invalid && <p id={validationId} role="alert">{invalid}</p>}
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy || output === undefined} onClick={copy}>Copy JSON</button>
          <button className="wwk-btn primary" disabled={busy || output === undefined} onClick={save}>Save JSON</button>
          {copied && <span role="status">Copied JSON</span>}
        </div>
        {saved && <SendTo source="json" paths={[saved]} />}
      </section>
    </ToolPanel>
  );
}
