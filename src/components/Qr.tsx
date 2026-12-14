import { useMemo, useRef, useState } from "react";
import { encode } from "fast-png";
import qrcode from "qrcode-generator";
import { invoke } from "../invoke";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { channels, ratio } from "./colors";
import { savePath, ToolPanel } from "./ToolPanel";

type Correction = "L" | "M" | "Q" | "H";
type Run = { x: number; y: number; length: number };
type Format = "png" | "svg";

const utf8 = new TextEncoder();
const maxPayloadBytes = 2953;
const maxSize = 2048;
const minMargin = 4;
const maxMargin = Math.floor((maxSize - 21) / 2);
const corrections: ReadonlyArray<[Correction, string]> = [
  ["L", "Low (7%)"], ["M", "Medium (15%)"], ["Q", "Quartile (25%)"], ["H", "High (30%)"],
];
const defaults = {
  text: "", foreground: "#000000", background: "#ffffff", correction: "M" as Correction,
  size: "512", margin: String(minMargin),
};

qrcode.stringToBytes = text => Array.from(utf8.encode(text));

function makeMatrix(text: string, correction: Correction) {
  if (!text.trim()) return {};
  const capacity = "Text is too long for this error correction level. Shorten it or choose a lower level.";
  if (text.length > maxPayloadBytes || utf8.encode(text).length > maxPayloadBytes) return { error: capacity };

  const matrix = qrcode(0, correction);
  matrix.addData(text, "Byte");
  try {
    matrix.make();
    return { matrix };
  } catch (error) {
    return { error: String(error).startsWith("code length overflow") ? capacity : "Could not generate the QR code." };
  }
}

function darkRuns(matrix: NonNullable<ReturnType<typeof makeMatrix>["matrix"]>, margin: number) {
  const modules = matrix.getModuleCount();
  const runs: Run[] = [];
  for (let row = 0; row < modules; row++) {
    let start = 0;
    while (start < modules) {
      if (!matrix.isDark(row, start)) {
        start++;
        continue;
      }
      let end = start + 1;
      while (end < modules && matrix.isDark(row, end)) end++;
      runs.push({ x: start + margin, y: row + margin, length: end - start });
      start = end;
    }
  }
  return runs;
}

function pngData(runs: Run[], pixels: number, scale: number, foreground: string, background: string) {
  const dark = channels(foreground);
  const light = channels(background);
  const stride = pixels * 3;
  const data = new Uint8Array(pixels * stride);
  for (let x = 0; x < stride; x += 3) data.set(light, x);
  for (let y = 1; y < pixels; y++) data.copyWithin(y * stride, 0, stride);
  for (const run of runs) {
    const startX = run.x * scale * 3;
    const endX = startX + run.length * scale * 3;
    for (let row = run.y * scale; row < (run.y + 1) * scale; row++) {
      const rowStart = row * stride;
      for (let offset = rowStart + startX; offset < rowStart + endX; offset += 3) data.set(dark, offset);
    }
  }
  const png = encode({ width: pixels, height: pixels, channels: 3, depth: 8, data });
  let binary = "";
  for (const byte of png) binary += String.fromCharCode(byte);
  return "data:image/png;base64," + btoa(binary);
}

export function Qr() {
  const [draft, setDraft] = useState(defaults);
  const [saved, setSaved] = useState<string>();
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, track] = usePending();
  const revision = useRef(0);
  useToolStatus(busy, dirty);

  const { text, foreground, background, correction } = draft;
  const { matrix, error: matrixError } = useMemo(() => makeMatrix(text, correction), [text, correction]);
  const size = Number(draft.size);
  const margin = Number(draft.margin);
  const side = (matrix?.getModuleCount() ?? 21) + 2 * margin;
  const validMargin = Number.isInteger(margin) && margin >= minMargin && margin <= maxMargin;
  const validSize = Number.isInteger(size) && size >= side && size <= maxSize;
  const scale = Math.floor(size / side);
  const pixels = side * scale;
  const warning = ratio(foreground, background) < 4.5;
  const validation = matrixError || (!validMargin ? `Margin must be a whole number of at least ${minMargin} and at most ${maxMargin} modules.`
    : side > maxSize ? "Reduce the margin to fit the QR code within the maximum export size."
    : !validSize ? `Export size must be a whole number between ${side} and ${maxSize} pixels.`
    : foreground === background ? "Choose different foreground and background colors." : "");
  const runs = useMemo(() => matrix && validMargin && side <= maxSize ? darkRuns(matrix, margin) : undefined,
    [matrix, validMargin, side, margin]);
  const pathData = useMemo(() => runs?.map(({ x, y, length }) => `M${x} ${y}h${length}v1h-${length}z`).join(""), [runs]);
  const previewPixels = side * Math.max(1, Math.floor(220 / side));

  function update<Key extends keyof typeof draft>(key: Key, value: (typeof draft)[Key]) {
    revision.current++;
    setDraft(current => ({ ...current, [key]: value }));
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
        const actual = format === "svg"
          ? await invoke<string>("save_text", {
            path,
            content: [
              `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges">`,
              `<rect width="${side}" height="${side}" fill="${background}"/>`,
              `<path fill="${foreground}" d="${pathData}"/>`,
              "</svg>",
            ].join("\n"),
          })
          : await invoke<string>("save_raster", { path, data: pngData(runs, pixels, scale, foreground, background) });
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
    <ToolPanel title="QR Code Generator" busy={busy} error={validation || error}>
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
          ) : <p className="tool-note">{text.trim() ? "Preview unavailable." : "Enter text or a URL to preview the code."}</p>}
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
