import { Presets } from "../automation/Presets";
import { useRef, useState } from "react";
import { invoke } from "../invoke";
import { images } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { copyText, pickFile, savePath, ToolPanel } from "./ToolPanel";

type Art = { path: string; width: number; height: number; preview: string; animated: boolean };
const counts = [2, 3, 4, 5, 6, 7, 8, 9, 10];
const variable = (index: number) => `--palette-${index + 1}`;

export function Palette() {
  const [art, setArt] = useState<Art>();
  const [count, setCount] = useState(5);
  const [colors, setColors] = useState<string[]>();
  const [saved, setSaved] = useState<string>();
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const [busy, track] = usePending();
  const revision = useRef(0);
  useToolStatus(busy, false);

  const css = colors?.length
    ? `:root {\n${colors.map((hex, index) => `  ${variable(index)}: ${hex};`).join("\n")}\n}\n`
    : "";

  function clearActions() {
    setSaved(undefined);
    setCopied("");
    setError("");
  }

  function clearPalette() {
    revision.current++;
    clearActions();
    setColors(undefined);
  }

  const select = useInputLoader(async ({ path }) => {
    clearActions();
    const info = await track(invoke<Omit<Art, "path">>("inspect_art", { path }));
    clearPalette();
    setArt({ ...info, path });
  });

  async function extract() {
    if (!art) return;
    clearPalette();
    const current = revision.current;
    try {
      const result = await track(invoke<string[]>("extract_palette", { path: art.path, count }));
      if (revision.current === current) setColors(result);
    } catch (e) {
      if (revision.current === current) setError(String(e));
    }
  }

  async function copy(value: string, label: string) {
    const current = revision.current;
    setCopied("");
    setError("");
    try {
      await track(copyText(value));
      if (revision.current === current) setCopied(label);
    } catch (e) {
      if (revision.current === current) setError(String(e));
    }
  }

  async function save() {
    if (!css) return;
    const current = revision.current;
    await track((async () => {
      try {
        const path = await savePath("palette.css", "css");
        if (!path || revision.current !== current) return;
        clearActions();
        const output = await invoke<string>("save_text", { path, content: css });
        if (revision.current === current) setSaved(output);
      } catch (e) {
        if (revision.current !== current) return;
        clearActions();
        setError(String(e));
      }
    })());
  }

  return (
    <ToolPanel
      presets={<Presets tool="palette" disabled={busy} draft={{ count }}
        apply={o => {
          setCount(o.count);
          clearPalette();
        }} />}
      title="Color Palette Extractor" busy={busy} error={error}
      description="Extract dominant colors from an image and export them as CSS variables.">
      <section className="tool-section">
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy}
            onClick={() => void select(() => pickFile("Open an image", "Images", images), "file", clearActions)}>Open image</button>
          {art
            ? <span className="tool-note" title={art.path}>{art.path.split(/[\\/]/).pop()} · {art.width} × {art.height} px</span>
            : <span className="tool-note">PNG, JPEG, WebP, BMP, TIFF or GIF</span>}
        </div>
        {art && <img className="palette-preview" src={art.preview} alt="Source image preview" />}
        {art?.animated && <p className="tool-note">Animated image. Only the first frame will be sampled.</p>}
        <div className="tool-row">
          <label className="tool-row">
            Maximum colors
            <select className="wwk-input" value={count} onChange={event => {
              setCount(Number(event.target.value));
              clearPalette();
            }}>
              {counts.map(value => <option key={value}>{value}</option>)}
            </select>
          </label>
          <button className="wwk-btn primary" disabled={!art || busy} onClick={extract}>Extract palette</button>
        </div>
      </section>
      {colors?.length === 0 && <p role="status">The image has no visible colors.</p>}
      {!!colors?.length && <section className="tool-section">
        <h2>Dominant colors</h2>
        <ul className="palette-swatches">
          {colors.map((hex, index) => {
            const rgb = `rgb(${[1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16)).join(", ")})`;
            return (
              <li key={hex}>
                <span className="palette-chip" style={{ background: hex }} aria-hidden="true" />
                <div className="palette-color">
                  <strong className="mono">{hex}</strong>
                  <code className="tool-note">{rgb}</code>
                  <code className="tool-note">{variable(index)}</code>
                  <div className="tool-row">
                    <button className="wwk-btn" aria-label={`Copy HEX ${hex}`} disabled={busy}
                      onClick={() => void copy(hex, hex)}>HEX</button>
                    <button className="wwk-btn" aria-label={`Copy RGB ${hex}`} disabled={busy}
                      onClick={() => void copy(rgb, rgb)}>RGB</button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy} onClick={() => void copy(css, "CSS")}>Copy CSS</button>
          <button className="wwk-btn" disabled={busy} onClick={save}>Save CSS</button>
          {copied && <span role="status">Copied {copied}</span>}
        </div>
        {saved && <SendTo source="palette" paths={[saved]} />}
      </section>}
    </ToolPanel>
  );
}
