import { Presets } from "../automation/Presets";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "../invoke";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { ratio } from "./colors";
import { savePath, ToolPanel } from "./ToolPanel";
import type { Correction, Matrix, QrRequest, QrResponse } from "./qrImage";

type Generation = { revision: number; matrix?: Matrix; error?: string; retry?: boolean };
type Format = "png" | "svg";

const maxSize = 2048;
const minMargin = 4;
const maxMargin = Math.floor((maxSize - 21) / 2);
const corrections: ReadonlyArray<[Correction, string]> = [
  ["L", "Low (7%)"], ["M", "Medium (15%)"], ["Q", "Quartile (25%)"], ["H", "High (30%)"],
];
const defaults = {
  text: "", foreground: "#000000", background: "#ffffff", correction: "M" as Correction,
  size: "512", margin: String(minMargin), generation: 0,
};

function requestQr(request: QrRequest, signal?: AbortSignal) {
  return new Promise<QrResponse>((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(new URL("./qrImage.worker.ts", import.meta.url), { type: "module" });
    function finish() {
      worker.terminate();
      signal?.removeEventListener("abort", abort);
    }
    function abort() {
      finish();
      reject(signal?.reason);
    }
    function fail() {
      finish();
      reject(Error("The QR worker stopped. Try again."));
    }
    worker.onmessage = ({ data }: MessageEvent<QrResponse>) => {
      finish();
      resolve(data);
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    signal?.addEventListener("abort", abort, { once: true });
    try {
      worker.postMessage(request);
    } catch {
      fail();
    }
  });
}

export function Qr() {
  const [draft, setDraft] = useState(defaults);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [result, setResult] = useState<Generation>();
  const [saved, setSaved] = useState<string>();
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, track] = usePending();
  const revision = useRef(0);
  const { text, foreground, background, correction, generation } = draft;
  const hasText = !!text.trim();
  const currentResult = hasText && result?.revision === generation ? result : undefined;
  const matrix = currentResult?.matrix;
  const generating = hasText && !needsRefresh && !currentResult;
  useToolStatus(busy || generating, dirty);

  useEffect(() => {
    if (!hasText || needsRefresh) return;
    const controller = new AbortController();
    requestQr({ kind: "matrix", text, correction }, controller.signal).then(response => {
      if (controller.signal.aborted) return;
      if ("matrix" in response) setResult({ revision: generation, matrix: response.matrix });
      else if ("error" in response) setResult({ revision: generation, error: response.error });
    }).catch(() => {
      if (!controller.signal.aborted) {
        setResult({ revision: generation, error: "Could not generate the QR preview.", retry: true });
      }
    });
    return () => controller.abort();
  }, [hasText, text, correction, generation, needsRefresh]);

  const size = Number(draft.size);
  const margin = Number(draft.margin);
  const side = (matrix?.modules ?? 21) + 2 * margin;
  const validMargin = Number.isInteger(margin) && margin >= minMargin && margin <= maxMargin;
  const validSize = Number.isInteger(size) && size >= side && size <= maxSize;
  const scale = Math.floor(size / side);
  const pixels = side * scale;
  const warning = ratio(foreground, background) < 4.5;
  const validation = currentResult?.error || (!validMargin ? `Margin must be a whole number of at least ${minMargin} and at most ${maxMargin} modules.`
    : side > maxSize ? "Reduce the margin to fit the QR code within the maximum export size."
    : !validSize ? `Export size must be a whole number between ${side} and ${maxSize} pixels.`
    : foreground === background ? "Choose different foreground and background colors." : "");
  const runs = validMargin && side <= maxSize ? matrix?.runs : undefined;
  const pathData = useMemo(() => runs?.map(({ x, y, length }) => `M${x + margin} ${y + margin}h${length}v1h-${length}z`).join(""), [runs, margin]);
  const previewPixels = side * Math.max(1, Math.floor(220 / side));

  function update<Key extends keyof typeof draft>(key: Key, value: (typeof draft)[Key]) {
    revision.current++;
    if (key === "text" || key === "correction") setNeedsRefresh(false);
    setDraft(current => ({
      ...current,
      [key]: value,
      generation: current.generation + (key === "text" || key === "correction" ? 1 : 0),
    }));
    setDirty(true);
    setSaved(undefined);
    setError("");
  }

  async function save(format: Format) {
    if (!runs || validation || busy) return;
    const current = revision.current;
    await track((async () => {
      try {
        const path = await savePath("qr-code." + format, format);
        if (!path || current !== revision.current) return;
        setSaved(undefined);
        setError("");
        let actual: string;
        if (format === "svg") {
          actual = await invoke<string>("save_text", {
            path,
            content: [
              `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges">`,
              `<rect width="${side}" height="${side}" fill="${background}"/>`,
              `<path fill="${foreground}" d="${pathData}"/>`,
              "</svg>",
            ].join("\n"),
          });
        } else {
          const response = await requestQr({ kind: "png", settings: { runs, pixels, scale, margin, foreground, background } });
          if (current !== revision.current) return;
          if (!("data" in response)) throw Error("error" in response ? response.error : "Could not generate the PNG.");
          actual = await invoke<string>("save_raster", { path, data: response.data });
        }
        if (current !== revision.current) return;
        setSaved(actual);
        setDirty(false);
      } catch (error) {
        if (current !== revision.current) return;
        setSaved(undefined);
        setError(String(error));
      }
    })());
  }

  return (
    <ToolPanel
      presets={<Presets tool="qr" disabled={busy || generating} draft={draft}
        apply={o => {
          revision.current++;
          const changed = correction !== o.correction;
          if (changed && hasText) setNeedsRefresh(true);
          setDraft({ ...draft, ...o, generation: generation + (changed ? 1 : 0) });
          setDirty(true);
          setSaved(undefined);
          setError("");
        }} />}
      title="QR Code Generator" busy={busy || generating} error={validation || error}>
      <div className="tool-grid">
        <section className="tool-section" aria-label="QR settings">
          <label>Text or URL
            <textarea className="wwk-textarea mono developer-textarea" rows={3} value={text} spellCheck={false}
              onChange={event => update("text", event.target.value)} />
          </label>
          <div className="tool-row">
            <label className="tool-row">Foreground
              <input type="color" value={foreground} onChange={event => update("foreground", event.target.value)} />
            </label>
            <label className="tool-row">Background
              <input type="color" value={background} onChange={event => update("background", event.target.value)} />
            </label>
          </div>
          {warning && <p className="tool-note" role="status">Low contrast can make the QR code hard to scan.</p>}
          <label className="tool-row">Error correction
            <select className="wwk-input" value={correction}
              onChange={event => update("correction", event.target.value as Correction)}>
              {corrections.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <div className="qr-dimensions">
            <label>Export size (px)
              <input className="wwk-input" type="number" min={validMargin ? side : undefined} max={maxSize} step={1}
                value={draft.size} aria-invalid={validMargin && !validSize}
                onChange={event => update("size", event.target.value)} />
            </label>
            <label>Margin (modules)
              <input className="wwk-input" type="number" min={minMargin} max={maxMargin} step={1} value={draft.margin}
                aria-invalid={!validMargin} onChange={event => update("margin", event.target.value)} />
            </label>
          </div>
        </section>
        <section className="tool-section qr-output" aria-label="QR output">
          {pathData ? (
            <svg role="img" aria-label="QR code preview" width={previewPixels} height={previewPixels}
              viewBox={`0 0 ${side} ${side}`} shapeRendering="crispEdges">
              <rect width={side} height={side} fill={background} />
              <path fill={foreground} d={pathData} />
            </svg>
          ) : needsRefresh ? (
            <button className="wwk-btn" type="button" onClick={() => setNeedsRefresh(false)}>Refresh preview</button>
          ) : !generating && <p className="tool-note">{hasText ? "Preview unavailable." : "Enter text or a URL to preview the code."}</p>}
          {currentResult?.retry && <button className="wwk-btn" type="button"
            onClick={() => setDraft(current => ({ ...current, generation: current.generation + 1 }))}>Retry preview</button>}
          {runs && !validation && <p className="tool-note">{pixels} × {pixels} pixels · {scale} px per module</p>}
          <div className="tool-row">
            <button className="wwk-btn primary" disabled={!runs || !!validation || busy} onClick={() => void save("png")}>Save PNG</button>
            <button className="wwk-btn" disabled={!runs || !!validation || busy} onClick={() => void save("svg")}>Save SVG</button>
          </div>
          {saved && <SendTo source="qr" paths={[saved]} />}
        </section>
      </div>
    </ToolPanel>
  );
}
