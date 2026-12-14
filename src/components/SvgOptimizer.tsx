import { Presets } from "../automation/Presets";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "../invoke";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { copyText, pickFile, savePath, ToolPanel } from "./ToolPanel";
import type { SvgRequest, SvgResponse, SvgResult } from "./svgOptimize.worker";

function Preview({ label, svg, bytes }: { label: string; svg: string; bytes: number }) {
  const src = useMemo(() => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg), [svg]);
  return (
    <figure>
      <figcaption>{label} · {bytes.toLocaleString()} bytes</figcaption>
      <div className="thumbnail-preview">
        <img alt={label + " SVG"} src={src} draggable={false} />
      </div>
    </figure>
  );
}

export function SvgOptimizer() {
  const [source, setSource] = useState<{ path: string; xml: string; preview: SvgResult }>();
  const [precision, setPrecision] = useState(3);
  const [removeMetadata, setRemoveMetadata] = useState(false);
  const [result, setResult] = useState<SvgResult>();
  const [saved, setSaved] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [busy, track] = usePending();
  const job = useRef<Worker | null>(null);
  useToolStatus(busy, dirty);
  useEffect(() => () => { job.current?.terminate(); }, []);

  async function run(request: SvgRequest) {
    const worker = new Worker(new URL("./svgOptimize.worker.ts", import.meta.url), { type: "module" });
    job.current = worker;
    let timer: number | undefined;
    try {
      return await new Promise<SvgResult>((resolve, reject) => {
        timer = window.setTimeout(() => reject(Error("SVG processing timed out.")), 15000);
        worker.onerror = worker.onmessageerror = () => reject(Error("Could not process the SVG."));
        worker.onmessage = ({ data }: MessageEvent<SvgResponse>) => {
          if ("error" in data) reject(Error(data.error));
          else resolve(data);
        };
        worker.postMessage(request);
      });
    } finally {
      window.clearTimeout(timer);
      worker.terminate();
      job.current = null;
    }
  }

  function clearActions() {
    setSaved(undefined);
    setCopied(false);
    setError("");
  }

  function resetOutput() {
    clearActions();
    setDirty(false);
    setResult(undefined);
  }

  const select = useInputLoader(async ({ path }) => {
    clearActions();
    const xml = await track(invoke<string>("read_utf8", { path }));
    const preview = await track(run({ xml }));
    resetOutput();
    setSource({ path, xml, preview });
  });

  async function optimize() {
    if (!source) return;
    resetOutput();
    try {
      setResult(await track(run({ xml: source.xml, options: { precision, removeMetadata } })));
      setDirty(true);
    } catch (error) {
      setError(String(error));
    }
  }

  async function exportResult(copy: boolean) {
    if (!result) return;
    setError("");
    try {
      if (copy) {
        await track(copyText(result.svg));
        setCopied(true);
      } else {
        const path = await track(savePath("optimized.svg", "svg"));
        if (!path) return;
        setSaved(undefined);
        setSaved(await track(invoke<string>("save_text", { path, content: result.svg })));
      }
      setDirty(false);
    } catch (error) {
      clearActions();
      setError(String(error));
    }
  }

  const savings = result ? result.beforeBytes - result.afterBytes : 0;
  return (
    <ToolPanel
      presets={<Presets tool="svgopt" disabled={busy} draft={{ precision, removeMetadata }}
        apply={o => {
          resetOutput();
          setPrecision(o.precision);
          setRemoveMetadata(o.removeMetadata);
        }} />}
      title="SVG Optimizer" busy={busy} error={error}
      description="Open a static SVG up to 1 MiB. Scripts, stylesheets and external resources are blocked.">
      <section className="tool-section">
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy}
            onClick={() => void select(() => pickFile("Open SVG", "SVG", ["svg"]), "file", clearActions)}>
            Open SVG
          </button>
          <label className="tool-row">Precision
            <select className="wwk-input" value={precision} disabled={busy} onChange={event => {
              resetOutput();
              setPrecision(Number(event.target.value));
            }}>
              {[0, 1, 2, 3, 4, 5, 6, 7, 8].map(n => <option key={n} value={n}>{n} decimals</option>)}
            </select>
          </label>
          <label>
            <input type="checkbox" checked={removeMetadata} disabled={busy} onChange={event => {
              resetOutput();
              setRemoveMetadata(event.target.checked);
            }} /> Remove metadata
          </label>
          <button className="wwk-btn primary" disabled={busy || !source} onClick={optimize}>Optimize</button>
        </div>
        {source && <>
          <span className="tool-note" title={source.path}>{source.path.split(/[\\/]/).pop()}</span>
          <div className="tool-grid">
            <Preview label="Original" svg={source.preview.svg} bytes={source.preview.beforeBytes} />
            {result && <Preview label="Optimized" svg={result.svg} bytes={result.afterBytes} />}
          </div>
        </>}
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy || !result} onClick={() => exportResult(true)}>Copy markup</button>
          <button className="wwk-btn" disabled={busy || !result} onClick={() => exportResult(false)}>Save SVG</button>
          {result && <span role="status">
            {Math.abs(savings).toLocaleString()} bytes {savings < 0 ? "larger" : "saved"}
            {" (" + Math.abs(100 * savings / result.beforeBytes).toFixed(1) + "%)"}
          </span>}
          {copied && <span role="status">Copied markup</span>}
        </div>
        {saved && <SendTo source="svgopt" paths={[saved]} />}
      </section>
    </ToolPanel>
  );
}
