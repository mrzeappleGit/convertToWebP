import { Presets } from "../automation/Presets";
import { useEffect, useRef, useState } from "react";
import { invoke } from "../invoke";
import { images } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { encodeBytes } from "./base64Text";
import { runCreative } from "./creativeJobs";
import { MaskEditor } from "./MaskEditor";
import { pickFile, savePath, ToolPanel } from "./ToolPanel";

type Photo = { path: string; image: ImageData; hash: string };
type Mask = { width: number; height: number; hash: string; alpha: string };

async function preview(path: string): Promise<Photo> {
  const data = await invoke<ArrayBuffer>("preview_cutout", { path });
  // Native preview ends in two little-endian dimensions and the source digest.
  const end = data.byteLength - 40;
  const trailer = new DataView(data, end);
  const image = new ImageData(new Uint8ClampedArray(data, 0, end), trailer.getUint32(0, true), trailer.getUint32(4, true));
  const hash = encodeBytes(new Uint8Array(data, end + 8));
  return { path, hash, image };
}

export function Background() {
  const [photo, setPhoto] = useState<Photo>();
  const [alpha, setAlpha] = useState<Uint8Array>();
  const [brushSize, setBrushSize] = useState(20);
  const [backdrop, setBackdrop] = useState<"checker" | "light" | "dark">("checker");
  const [format, setFormat] = useState("png");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [dirty, setDirty] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [busy, track] = usePending();
  const version = useRef(0);
  const job = useRef<AbortController | null>(null);
  const editor = useRef<{ encode: () => string }>(null);
  useToolStatus(busy, dirty);
  useEffect(() => () => { version.current++; job.current?.abort(); }, []);

  function clearOutput() {
    setSaved("");
    setError("");
  }

  const select = useInputLoader(async ({ path }) => {
    const id = ++version.current;
    clearOutput();
    const next = await track(preview(path));
    if (id !== version.current) throw Error("The selection changed.");
    setPhoto(next);
    setBrushSize(Math.min(80, Math.max(1, Math.round(next.image.width / 50))));
    setBackdrop("checker");
    setDirty(false);
    setAlpha(undefined);
  });

  async function process(exporting: boolean) {
    if (!photo || busy || job.current) return;
    const { path, hash, image: { width, height } } = photo;
    const id = version.current;
    const controller = new AbortController();
    job.current = controller;
    try {
      const name = path.split(/[\\/]/).pop()!.replace(/\.[^.]*$/, "");
      const target = exporting ? await savePath(name + "-cutout." + format, format) : null;
      if ((exporting && !target) || id !== version.current) return;
      clearOutput();
      setProgress(0);
      if (target) {
        const mask: Mask = { width, height, hash, alpha: editor.current!.encode() };
        const result = await runCreative<string>("export_cutout", { path, mask, target }, controller.signal, setProgress);
        if (id !== version.current) return;
        setSaved(result);
        setDirty(false);
      } else {
        const mask = await runCreative<Mask>("segment_image", { path }, controller.signal, setProgress);
        if (id !== version.current || controller.signal.aborted) return;
        if (mask.hash !== hash || mask.width !== width || mask.height !== height) {
          throw Error("The photo changed. Open it again before running.");
        }
        const binary = atob(mask.alpha);
        if (binary.length !== width * height) throw Error("Invalid mask length.");
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
        setAlpha(bytes);
        setDirty(true);
      }
    } catch (e) {
      if (id === version.current && !controller.signal.aborted) {
        setSaved("");
        setError(String(e));
      }
    } finally {
      job.current = null;
      setProgress(undefined);
    }
  }

  return (
    <ToolPanel
      presets={<Presets tool="background" disabled={busy || !photo} draft={{ format, brushSize, backdrop }}
        apply={o => {
          clearOutput();
          setFormat(o.format);
          setBrushSize(o.brushSize);
          setBackdrop(o.backdrop);
        }} />}
      title="Background Remover" busy={busy} error={error}
      description="Run U²-Net locally. Install it in Menu → Optional models. Animated images use the first frame.">
      <div className="tool-row">
        <button className="wwk-btn" disabled={busy}
          onClick={() => void select(() => pickFile("Open photo", "Images", images), "file", clearOutput)}>Open photo</button>
        {photo && <>
          <strong title={photo.path}>{photo.path.split(/[\\/]/).pop()}</strong>
          <span className="tool-note">{photo.image.width} × {photo.image.height}</span>
        </>}
        {alpha && <label className="tool-row">Format
          <select className="wwk-input" disabled={busy} value={format}
            onChange={e => { clearOutput(); setFormat(e.target.value); }}>
            <option value="png">PNG</option>
            <option value="webp">WebP</option>
          </select>
        </label>}
        <button className="wwk-btn primary" disabled={busy || !photo}
          onClick={() => void track(process(!!alpha))}>{alpha ? "Export" : "Run"}</button>
        {progress !== undefined && <>
          <progress aria-label="Job progress" value={progress} max={1} />
          <button className="wwk-btn" onClick={() => job.current?.abort()}>Cancel</button>
        </>}
      </div>
      {photo && <MaskEditor key={photo.hash + (alpha ? "-edit" : "")} ref={editor} image={photo.image} alpha={alpha} disabled={busy}
        size={brushSize} setSize={setBrushSize} background={backdrop} setBackground={setBackdrop}
        changed={() => { clearOutput(); setDirty(true); }} />}
      {saved && <SendTo source="background" paths={[saved]} />}
    </ToolPanel>
  );
}
