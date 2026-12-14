import { Presets } from "../automation/Presets";
import { useEffect, useRef, useState } from "react";
import { invoke } from "../invoke";
import { images } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { encodeBytes } from "./base64Text";
import { channels } from "./colors";
import { manualJob } from "./creativeJobs";
import { submit } from "../automation/queue";
import { pickFile, pickFolder, ToolPanel } from "./ToolPanel";

type Photo = { path: string; canvas: HTMLCanvasElement; hash: string };
type Layout = { crop: [number, number, number, number]; dest: [number, number, number, number] };
type Variant = {
  name: string; label: string; selected: boolean; width: string; height: string;
  focus: [number, number]; fit: boolean; color: string; dirty: boolean;
};
type Result = { label: string; path?: string; error?: string };

function size(name: string, width: number, height: number, selected = true): Variant {
  return { name, label: name, selected, width: String(width), height: String(height),
    focus: [0.5, 0.5], fit: false, color: "#ffffff", dirty: false };
}
const presets = [
  size("Square", 1080, 1080), size("Portrait", 1080, 1350), size("Story", 1080, 1920),
  size("Landscape thumbnail", 1280, 720, false), size("Link card", 1200, 630, false),
];

function dimensionsValid({ width, height }: Variant) {
  return [width, height].every(d => Number.isInteger(+d) && +d > 0 && +d <= 8192)
    && +width * +height <= 16_777_216;
}

function validationError(selected: Variant[]) {
  const names = new Set<string>();
  for (const v of selected) {
    if (!dimensionsValid(v)) return v.name + " needs whole pixels from 1 to 8192 per side and up to 16,777,216 in total.";
    const label = v.label.trim().toLowerCase();
    if (!label || /[<>:"/\\|?*\p{Cc}]/u.test(label)) return v.name + " needs a valid filename label.";
    if (names.has(label)) return "Give each selected size a different label.";
    names.add(label);
  }
  return "";
}

async function loadPhoto(path: string): Promise<Photo> {
  // Share the oriented RGBA preview and digest with Background Remover.
  const data = await invoke<ArrayBuffer>("preview_cutout", { path });
  const end = data.byteLength - 40;
  const trailer = new DataView(data, end);
  const canvas = document.createElement("canvas");
  canvas.width = trailer.getUint32(0, true);
  canvas.height = trailer.getUint32(4, true);
  const pixels = new ImageData(new Uint8ClampedArray(data, 0, end), canvas.width, canvas.height);
  canvas.getContext("2d")!.putImageData(pixels, 0, 0);
  return { path, canvas, hash: encodeBytes(new Uint8Array(data, end + 8)) };
}

function geometry(v: Variant) {
  return { width: +v.width, height: +v.height, focus: v.focus, fit: v.fit };
}

function Preview({ photo, variant }: { photo: Photo; variant: Variant }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const canvas = ref.current!;
    const source = photo.canvas;
    const { width, height } = geometry(variant);
    const scale = 640 / Math.max(width, height);
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    let active = true;
    invoke<Layout>("variant_layout", { source: [source.width, source.height], ...geometry(variant) })
      .then(({ crop, dest }) => {
        if (!active) return;
        const context = canvas.getContext("2d")!;
        context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
        context.fillStyle = variant.color;
        context.fillRect(0, 0, width, height);
        context.clearRect(...dest);
        context.drawImage(source, ...crop, ...dest);
        setError("");
      }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [photo, variant]);
  return <>
    <canvas ref={ref} aria-label={variant.name + " preview"}
      style={{ width: "100%", height: "clamp(120px, 28vh, 250px)", objectFit: "contain", background: "var(--bg)" }} />
    {error && <p role="alert">{error}</p>}
  </>;
}

export function SocialResize() {
  const [photo, setPhoto] = useState<Photo>();
  const [previewPaused, setPreviewPaused] = useState(false);
  const [variants, setVariants] = useState(presets);
  const [busy, track] = usePending();
  const [error, setError] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [progress, setProgress] = useState<number>();
  const version = useRef(0);
  const job = useRef<AbortController | null>(null);
  const custom = useRef(0);
  useToolStatus(busy, variants.some(v => v.dirty));
  useEffect(() => () => { version.current++; job.current?.abort(); }, []);
  const selected = variants.filter(v => v.selected);
  const invalid = validationError(selected);
  const saved = results.flatMap(r => r.path ? [r.path] : []);

  function clearOutput() {
    setResults([]);
    setError("");
  }

  const select = useInputLoader(async ({ path }) => {
    const id = ++version.current;
    clearOutput();
    const next = await track(loadPhoto(path));
    if (id !== version.current) throw Error("The selection changed.");
    setPhoto(next);
    setPreviewPaused(false);
    setVariants(presets);
    custom.current = 0;
  });

  function edit(next: Variant[]) {
    setPreviewPaused(false);
    clearOutput();
    setVariants(next);
  }

  function update(v: Variant, patch: Partial<Variant>) {
    // Selecting a size for this batch leaves its saved or unsaved crop intact.
    const dirty = v.dirty || patch.selected === undefined;
    edit(variants.map(item => item === v ? { ...v, ...patch, dirty } : item));
  }

  async function exportAll() {
    if (!photo || busy || job.current || invalid || !selected.length) return;
    const id = version.current;
    const controller = new AbortController();
    job.current = controller;
    try {
      const folder = await pickFolder("Save social images");
      if (!folder || id !== version.current) return;
      clearOutput();
      const base = photo.path.split(/[\\/]/).pop()!.replace(/\.[^.]*$/, "");
      const prefix = folder.replace(/[\\/]$/, "") + (folder.includes("\\") ? "\\" : "/") + base + "-";
      const outcomes: Result[] = [];
      const jobs = selected.map(variant => manualJob("render_variant", {
        path: photo.path, sourceHash: photo.hash, ...geometry(variant),
        padding: [...channels(variant.color), 255], target: prefix + variant.label.trim() + ".png",
      }, { branch: variant.label.trim() }));
      const results = await submit(jobs, {
        progress: (index, value) => setProgress((index + value) / selected.length),
        settle(index, { value, error, canceled }) {
          if (canceled || id !== version.current) return;
          const variant = selected[index];
          const label = variant.label.trim();
          outcomes.push(error ? { label, error } : { label, path: value as string });
          if (!error && variant.dirty) {
            setVariants(current => current.map(v => v === variant ? { ...v, dirty: false } : v));
          }
          setResults([...outcomes]);
        },
      }, controller.signal).done;
      if (id !== version.current) return;
      if (results.some(r => r.canceled) && (outcomes.length < selected.length || outcomes.some(r => !r.path))) {
        setError("Export canceled. Completed files are kept.");
      }
    } catch (e) {
      if (id === version.current) { setResults([]); setError(String(e)); }
    } finally {
      job.current = null;
      setProgress(undefined);
    }
  }

  return (
    <ToolPanel
      presets={<Presets tool="social" disabled={busy || !photo} draft={{ variants: selected }}
        apply={o => {
          const sizes = o.variants.map((v, i) => ({
            ...size("Custom " + (i + 1), +v.width, +v.height), ...v, dirty: true,
          }));
          custom.current = sizes.length;
          edit([...presets.map(v => ({ ...v, selected: false })), ...sizes]);
          setPreviewPaused(true);
        }} />}
      title="Social Media Resizer" busy={busy} error={error || invalid}
      description="Choose sizes and frame each PNG separately. Animated images use the first frame.">
      <div className="tool-row">
        <button className="wwk-btn" disabled={busy}
          onClick={() => void select(() => pickFile("Open photo", "Images", images), "file", clearOutput)}>Open photo</button>
        {photo && <>
          <strong title={photo.path}>{photo.path.split(/[\\/]/).pop()}</strong>
          <span className="tool-note">{photo.canvas.width} × {photo.canvas.height}</span>
          <button className="wwk-btn" disabled={busy}
            onClick={() => edit([...variants, { ...size("Custom " + ++custom.current, 1080, 1080), dirty: true }])}>Add custom size</button>
        </>}
        {previewPaused && <button className="wwk-btn" onClick={() => setPreviewPaused(false)}>Preview sizes</button>}
        <button className="wwk-btn primary" disabled={!photo || busy || !!invalid || !selected.length}
          onClick={() => void track(exportAll())}>Export PNGs</button>
        {progress !== undefined && <>
          <progress aria-label="Batch progress" max={1} value={progress} />
          <button className="wwk-btn" onClick={() => job.current?.abort()}>Cancel</button>
        </>}
      </div>
      {!!results.length && <div>
        {results.map(r => <p key={r.label} role={r.error ? "alert" : undefined} style={{ userSelect: "text" }}>
          <strong>{r.label}</strong> · {r.path ?? r.error}
        </p>)}
        {!busy && !!saved.length && <SendTo source="social" paths={saved} />}
      </div>}
      {photo && <>
        <div className="tool-row">
          {variants.map(v => <label key={v.name}><input type="checkbox" checked={v.selected} disabled={busy}
            onChange={e => update(v, { selected: e.target.checked })} /> {v.name}</label>)}
        </div>
        <div className="tool-grid">
          {selected.map(v => <section className="tool-section" key={v.name} aria-label={v.name + " settings"}>
            <div className="tool-row">
              <h2>{v.name}</h2>
              {v.name.startsWith("Custom ") && <button className="wwk-btn" disabled={busy}
                onClick={() => edit(variants.filter(item => item !== v))}>Remove</button>}
            </div>
            {!previewPaused && dimensionsValid(v) && <Preview variant={v} photo={photo} />}
            <label>Label <input className="wwk-input" aria-label={v.name + " label"} value={v.label}
              disabled={busy} maxLength={64} onChange={e => update(v, { label: e.target.value })} /></label>
            <div className="tool-row">
              {(["width", "height"] as const).map(key => <label key={key}>{key === "width" ? "Width" : "Height"}{" "}
                <input type="number" className="wwk-input" min={1} max={8192} style={{ width: 85 }}
                  aria-label={v.name + " " + key} value={v[key]} disabled={busy}
                  onChange={e => update(v, { [key]: e.target.value })} />
              </label>)}
            </div>
            <label><input type="checkbox" checked={v.fit} disabled={busy} aria-label={v.name + " fit with padding"}
              onChange={e => update(v, { fit: e.target.checked })} /> Fit with padding</label>
            {v.fit ? <label className="tool-row">Padding color
              <input type="color" aria-label={v.name + " padding color"} value={v.color} disabled={busy}
                onChange={e => update(v, { color: e.target.value })} /> {v.color}
            </label> : ["Horizontal", "Vertical"].map((axis, i) => <label key={axis} className="tool-row">
              {axis} focus
              <input type="range" min={0} max={100} value={Math.round(v.focus[i] * 100)} disabled={busy}
                aria-label={v.name + " " + axis.toLowerCase() + " focus"}
                onChange={e => {
                  const focus: [number, number] = [...v.focus];
                  focus[i] = +e.target.value / 100;
                  update(v, { focus });
                }} />
              {Math.round(v.focus[i] * 100)}%
            </label>)}
          </section>)}
        </div>
      </>}
    </ToolPanel>
  );
}
