import { Presets } from "../automation/Presets";
import { useState } from "react";
import { invoke } from "../invoke";
import { images } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { useToolStatus } from "../workspace/session";
import { copyText, pickFile, pickFolder, ToolPanel } from "./ToolPanel";

type Art = { width: number; height: number; preview: string; animated: boolean };
type Icons = { paths: string[]; html: string };

export function Favicon() {
  const [art, setArt] = useState<Art & { path: string }>();
  const [crop, setCrop] = useState(false);
  const [solid, setSolid] = useState(false);
  const [color, setColor] = useState("#ffffff");
  const [saved, setSaved] = useState<Icons>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  useToolStatus(busy, false);

  function resetOutput() {
    setSaved(undefined);
    setCopied(false);
    setError("");
  }

  const select = useInputLoader(async ({ path }) => {
    setBusy(true);
    resetOutput();
    try {
      const info = await invoke<Art>("inspect_art", { path });
      setArt({ ...info, path });
    } finally {
      setBusy(false);
    }
  });

  async function save() {
    if (!art) return;
    setBusy(true);
    try {
      const folder = await pickFolder("Choose a destination for the new icons folder");
      if (!folder) return;
      resetOutput();
      setSaved(await invoke<Icons>("export_icons", {
        path: art.path, folder, crop, background: solid ? color : null,
      }));
    } catch (e) {
      resetOutput();
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy(html: string) {
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      await copyText(html);
      setCopied(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const sourceSize = art && (crop ? Math.min : Math.max)(art.width, art.height);
  return (
    <ToolPanel
      presets={<Presets tool="favicon" disabled={busy} draft={{ crop, solid, color }}
        apply={o => {
          setCrop(o.crop);
          setSolid(o.solid);
          setColor(o.color);
          resetOutput();
        }} />}
      title="Favicon Generator" busy={busy} error={error}
      description="Create browser icons, an Apple touch icon and a web manifest from one image.">
      <div className="tool-grid">
        <section className="tool-section">
          <h2>Source image</h2>
          <div className="tool-row">
            <button className="wwk-btn" disabled={busy}
              onClick={() => void select(() => pickFile("Open a logo", "Images", images), "file", resetOutput)}>Open image</button>
            <span className="tool-note">{art ? art.width + " × " + art.height + " px" : "PNG, JPEG, WebP, BMP, TIFF or GIF"}</span>
          </div>
          {art && <p className="mono">{art.path}</p>}
          {art?.animated && <p className="tool-note">Animated image. Only the first frame will be used.</p>}
          <div className="tool-row" role="group" aria-label="Image placement">
            {[false, true].map(value => (
              <label key={String(value)}>
                <input type="radio" name="favicon-placement" disabled={busy} checked={crop === value}
                  onChange={() => { setCrop(value); resetOutput(); }} /> {value ? "Center crop" : "Fit whole image"}
              </label>
            ))}
          </div>
          <div className="tool-row">
            <label><input type="checkbox" checked={solid} disabled={busy}
              onChange={e => { setSolid(e.target.checked); resetOutput(); }} /> Solid background</label>
            {solid && <input type="color" aria-label="Background color" disabled={busy} value={color}
              onChange={e => { setColor(e.target.value); resetOutput(); }} />}
          </div>
        </section>
        <section className="tool-section">
          <h2>Actual size</h2>
          <div className="icon-previews">
            {[16, 32, 48].map(size => (
              <figure key={size}>
                {art ? <img alt="" src={art.preview} width={size} height={size}
                  style={{ objectFit: crop ? "cover" : "contain", background: solid ? color : undefined }} />
                  : <span style={{ display: "inline-block", width: size, height: size, border: "1px dashed var(--border-strong)" }} />}
                <figcaption className="tool-note">{size} px</figcaption>
              </figure>
            ))}
          </div>
          {sourceSize !== undefined && sourceSize < 512 &&
            <p style={{ color: "var(--warn)" }}>Larger icons will be enlarged and may look soft.</p>}
        </section>
      </div>
      <div className="tool-row">
        <button className="wwk-btn primary" disabled={!art || busy} onClick={save}>Export icons</button>
        <p className="tool-note">New folder with an ICO, five PNGs, a manifest and HTML.</p>
      </div>
      {saved && <section className="tool-section">
        <h2>Saved in {saved.paths[0].replace(/[\\/][^\\/]+$/, "")}</h2>
        <SendTo source="favicon" paths={saved.paths} />
        <p>Place the icons and site.webmanifest beside your HTML page. Paste these links inside its <code>&lt;head&gt;</code>.</p>
        <pre>{saved.html}</pre>
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy} onClick={() => void copy(saved.html)}>Copy HTML</button>
          {copied && <span role="status">Copied</span>}
        </div>
      </section>}
    </ToolPanel>
  );
}
