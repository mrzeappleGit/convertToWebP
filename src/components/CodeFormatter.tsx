import { Presets } from "../automation/Presets";
import { useEffect, useRef, useState } from "react";
import { invoke } from "../invoke";
import { codeExtensions } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { copyText, pickFile, savePath, ToolPanel } from "./ToolPanel";
import type { FormatRequest, FormatResult, Indent, Language } from "./format.worker";

function languageFor(path: string): Language {
  switch (path.split(".").pop()?.toLowerCase()) {
    case "htm": case "html": return "html";
    case "js": case "mjs": case "cjs": return "js";
    case "css": return "css";
    case "sql": return "sql";
    default: throw Error("Choose HTML, CSS, JavaScript or SQL.");
  }
}

export function CodeFormatter() {
  const [text, setText] = useState("");
  const [lang, setLang] = useState<Language>("html");
  const [indent, setIndent] = useState<Indent>("2");
  const [source, setSource] = useState("");
  const [output, setOutput] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [working, setWorking] = useState(false);
  const [pending, track] = usePending();
  const job = useRef<Worker | null>(null);
  const revision = useRef(0);
  const busy = pending || working;
  useToolStatus(busy, dirty);

  useEffect(() => {
    if (!working) return;
    const worker = job.current;
    const timer = window.setTimeout(() => {
      if (!worker || job.current !== worker) return;
      worker.terminate();
      job.current = null;
      setWorking(false);
      setError("Formatting took too long. Try a smaller draft.");
    }, 15000);
    return () => {
      window.clearTimeout(timer);
      worker?.terminate();
    };
  }, [working]);

  function clearActions() {
    setSaved(undefined);
    setCopied(false);
    setError("");
  }

  function invalidate() {
    revision.current++;
    job.current?.terminate();
    job.current = null;
    setWorking(false);
    setOutput(undefined);
    clearActions();
  }

  const select = useInputLoader(async ({ path }) => {
    clearActions();
    const language = languageFor(path);
    const current = revision.current;
    const content = await track(invoke<string>("read_utf8", { path }));
    if (revision.current !== current) throw Error("The draft changed while reading the file.");
    invalidate();
    setText(content);
    setLang(language);
    setSource(path);
    setDirty(false);
  });

  function run(minify: boolean) {
    invalidate();
    function finish(result: FormatResult) {
      if (job.current !== worker) return;
      job.current = null;
      worker.terminate();
      setWorking(false);
      if ("error" in result) setError(result.error);
      else {
        setOutput(result.output);
        setDirty(true);
      }
    }
    let worker: Worker;
    try {
      worker = new Worker(new URL("./format.worker.ts", import.meta.url), { type: "module" });
      job.current = worker;
      setWorking(true);
      worker.onmessage = (event: MessageEvent<FormatResult>) => finish(event.data);
      worker.onerror = worker.onmessageerror = () => finish({ error: "Could not format this draft." });
      worker.postMessage({ text, lang, indent, minify } satisfies FormatRequest);
    } catch {
      invalidate();
      setError("Could not start the code formatter.");
    }
  }

  async function exportResult(copy: boolean) {
    if (output === undefined) return;
    const current = revision.current;
    setCopied(false);
    setError("");
    try {
      if (copy) {
        await track(copyText(output));
        if (revision.current !== current) return;
        setCopied(true);
      } else {
        const path = await track(savePath("formatted." + lang, lang));
        if (!path || revision.current !== current) return;
        setSaved(undefined);
        const actual = await track(invoke<string>("save_text", { path, content: output }));
        if (revision.current !== current) return;
        setSaved(actual);
      }
      setDirty(false);
    } catch (error) {
      if (revision.current !== current) return;
      clearActions();
      setError(String(error));
    }
  }

  return (
    <ToolPanel
      presets={<Presets tool="code" disabled={busy} draft={{ lang, indent }}
        apply={o => {
          invalidate();
          setLang(o.lang);
          setIndent(o.indent);
        }} />}
      title="Code Formatter" busy={busy} error={error}>
      <section className="tool-section">
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy}
            onClick={() => void select(() => pickFile("Open code", "Code", codeExtensions), "file", clearActions)}>
            Open file
          </button>
          <label className="tool-row">Language
            <select className="wwk-input" value={lang} onChange={event => {
              invalidate();
              setLang(event.target.value as Language);
            }}>
              <option value="html">HTML</option>
              <option value="css">CSS</option>
              <option value="js">JavaScript</option>
              <option value="sql">SQL</option>
            </select>
          </label>
          <label className="tool-row">Indentation
            <select className="wwk-input" value={indent} onChange={event => {
              invalidate();
              setIndent(event.target.value as Indent);
            }}>
              <option value="2">2 spaces</option>
              <option value="4">4 spaces</option>
              <option value="tab">Tabs</option>
            </select>
          </label>
          {lang === "sql" && <span className="tool-note">SQLite dialect</span>}
          {source && <span className="tool-note" title={source}>{source.split(/[\\/]/).pop()}</span>}
        </div>
        <div className="tool-grid">
          <label>Original
            <textarea className="wwk-textarea mono developer-textarea" rows={8} spellCheck={false}
              value={text} placeholder="Paste code or open a UTF-8 file (up to 1 MiB)" onChange={event => {
                invalidate();
                setText(event.target.value);
                setDirty(true);
              }} />
          </label>
          <label>Output
            <textarea className="wwk-textarea mono developer-textarea" rows={8} spellCheck={false}
              value={output ?? ""} readOnly />
          </label>
        </div>
        <div className="tool-row">
          <button className="wwk-btn primary" disabled={busy || !text.trim()} onClick={() => run(false)}>Format</button>
          <button className="wwk-btn" disabled={busy || !text.trim()} onClick={() => run(true)}>Minify</button>
          <button className="wwk-btn" disabled={busy || output === undefined} onClick={() => exportResult(true)}>Copy</button>
          <button className="wwk-btn" disabled={busy || output === undefined} onClick={() => exportResult(false)}>Save</button>
          {copied && <span role="status">Copied code</span>}
        </div>
        {saved && <SendTo source="code" paths={[saved]} />}
      </section>
    </ToolPanel>
  );
}
