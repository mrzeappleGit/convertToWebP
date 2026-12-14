import { Presets } from "../automation/Presets";
import { BrandChoice } from "../automation/BrandKits";
import { checkBrand, type BrandSnapshot } from "../automation/brand";
import { useEffect, useMemo, useRef, useState } from "react";
import licenses from "../assets/Watermark-licenses.txt?raw";
import { invoke } from "../invoke";
import { images } from "../workspace/catalog";
import { inspect, useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { channels } from "./colors";
import { runCreative } from "./creativeJobs";
import { pickFile, pickFolder, ToolPanel } from "./ToolPanel";

const anchors = {
  topLeft: "Top left", top: "Top center", topRight: "Top right",
  left: "Middle left", center: "Center", right: "Middle right",
  bottomLeft: "Bottom left", bottom: "Bottom center", bottomRight: "Bottom right",
};
const controls = [
  ["scale", "Width (%)", 1, 100], ["opacity", "Opacity (%)", 1, 100],
  ["marginX", "Horizontal margin (px)", 0, 8192], ["marginY", "Vertical margin (px)", 0, 8192],
] as const;
type Photo = { path: string; hash: string; width: number; height: number };
type Result = { progress?: number; saved?: string; message?: string };
type Draft = {
  text: string; font: string; color: string; logo?: Photo; useLogo: boolean;
  anchor: string; scale: string; opacity: string; marginX: string; marginY: string;
};
const initial: Draft = {
  text: "© Studio", font: "", color: "#ffffff", useLogo: false,
  anchor: "bottomRight", scale: "20", opacity: "70", marginX: "24", marginY: "24",
};

const nameOf = (path: string) => path.split(/[\\/]/).pop()!;
async function read(path: string, logo = false): Promise<Photo> {
  if (!images.includes(path.split(".").pop()!.toLowerCase())) throw Error("Choose a supported image.");
  return { ...await invoke<Photo>("watermark_info", { path, logo }), path };
}

function options(draft: Draft, font: string) {
  const { anchor, marginX, marginY, scale, opacity, text, color, logo, useLogo } = draft;
  return {
    anchor, marginX: +marginX, marginY: +marginY, scale: +scale, opacity: +opacity,
    mark: useLogo && logo ? { kind: "logo", path: logo.path, hash: logo.hash }
      : { kind: "text", text, font, color: channels(color) },
  };
}

export function Watermark() {
  const [queue, setQueue] = useState<Photo[]>([]);
  const [selected, setSelected] = useState("");
  const [previewPaused, setPreviewPaused] = useState(false);
  const [draft, setDraft] = useState(initial);
  const [brand, setBrand] = useState<BrandSnapshot>();
  const [fonts, setFonts] = useState<string[]>();
  const [error, setError] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [controller, setController] = useState<AbortController>();
  const [dirty, setDirty] = useState(false);
  const [busy, track] = usePending();
  const revision = useRef(0);
  useToolStatus(busy, dirty);

  const photo = queue.find(p => p.path === selected) ?? queue[0];
  const needsFonts = !previewPaused && !!photo && !draft.useLogo && !fonts;
  useEffect(() => {
    if (!needsFonts) return;
    let current = true;
    void invoke<string[]>("installed_fonts").then(list => {
      if (current) setFonts(list ?? []);
    }, e => { if (current) { setError(String(e)); setFonts([]); } });
    return () => { current = false; };
  }, [needsFonts]);

  const font = draft.font || ["ArialMT", "SegoeUI", "DejaVuSans", "Arial"].find(f => fonts?.includes(f)) || fonts?.[0] || "";
  const invalidNumber = controls.find(([key, , min, max]) =>
    !draft[key] || !Number.isInteger(+draft[key]) || +draft[key] < min || +draft[key] > max);
  const invalid = !photo ? "" : invalidNumber ? "Use a whole number from " + invalidNumber[2] + " to " + invalidNumber[3] + " for " + invalidNumber[1] + "."
    : draft.useLogo && !draft.logo ? "Choose a logo for this preset."
    : !draft.useLogo && font && fonts && !fonts.includes(font) ? "Choose an installed font for this preset."
    : !draft.useLogo && fonts && !font ? "No installed fonts found. Choose a logo instead."
    : !draft.useLogo && !draft.text.trim() ? "Enter watermark text." : "";
  const request = useMemo(() => !previewPaused && photo && !invalid && (draft.useLogo || font)
    ? { path: photo.path, sourceHash: photo.hash, settings: options(draft, font) } : null, [draft, font, invalid, photo, previewPaused]);
  const [preview, setPreview] = useState<{ request: typeof request; data?: string; error?: string }>();
  const current = preview?.request === request ? preview : undefined;
  useEffect(() => {
    if (!request) return;
    const task = new AbortController();
    const timer = window.setTimeout(() => {
      void runCreative<string>("preview_watermark", request, task.signal, () => {}).then(data => {
        if (!task.signal.aborted) setPreview({ request, data });
      }, e => { if (!task.signal.aborted) setPreview({ request, error: String(e) }); });
    }, 150);
    return () => { window.clearTimeout(timer); task.abort(); };
  }, [request]);

  function clearOutput() {
    setError("");
    setResults([]);
  }

  function edit(change: Partial<Draft>) {
    setPreviewPaused(false);
    setDraft({ ...draft, ...change });
    setDirty(true);
    clearOutput();
  }

  const open = useInputLoader(({ path }) => track((async () => {
    const token = ++revision.current;
    clearOutput();
    const next = await read(path);
    if (token !== revision.current) throw Error("A newer image was selected.");
    setPreviewPaused(false);
    setQueue([next]);
    setSelected(path);
    setDirty(false);
  })()));

  async function chooseLogo() {
    const token = ++revision.current;
    const input = await inspect(() => pickFile("Choose logo", "Images", images), "file");
    if (!input) return;
    const logo = await read(input.path, true);
    if (token === revision.current) {
      // A manual logo replaces only the image. Keep the approved text style
      // and font fingerprints for a later switch back to Text.
      setBrand(kit => kit && { ...kit, logo: null });
      edit({ logo, useLogo: true });
    }
  }

  async function add() {
    const token = ++revision.current;
    const paths = await invoke<string[]>("pick_watermark_images");
    if (!paths?.length) return;
    const next = [...queue];
    const failures: string[] = [];
    for (const path of new Set(paths)) {
      try {
        const input = await inspect(path, "file");
        if (input && !next.some(p => p.path === input.path)) next.push(await read(input.path));
      } catch (e) { failures.push(nameOf(path) + " — " + String(e)); }
    }
    if (revision.current !== token) return;
    if (failures.length || next.length !== queue.length) clearOutput();
    if (next.length !== queue.length) { setQueue(next); setDirty(true); }
    setError(failures.join(" · "));
  }

  async function run() {
    if (!current?.data || !request || busy) return;
    const folder = await pickFolder("Save watermarked images in");
    if (!folder) return;
    clearOutput();
    const prefix = folder.replace(/[\\/]$/, "") + (folder.includes("\\") ? "\\" : "/");
    // Reserve case-insensitive names for the whole batch. Native publication
    // may still choose a different suffix for files already on disk.
    const counts = new Map<string, number>();
    const targets = queue.map(({ path }) => {
      const stem = nameOf(path).replace(/\.[^.]+$/, "");
      const key = stem.toUpperCase();
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return prefix + stem + "-watermarked" + (count === 1 ? "" : " (" + count + ")") + ".png";
    });
    const task = new AbortController();
    setController(task);
    const outcomes: Result[] = [];
    function update(index: number, result: Result) {
      outcomes[index] = result;
      setResults([...outcomes]);
    }
    try {
      for (const [index, { path, hash }] of queue.entries()) {
        if (task.signal.aborted) {
          setResults([...outcomes, ...queue.slice(index).map(() => ({ message: "Skipped" }))]);
          return;
        }
        update(index, { progress: 0 });
        try {
          if (brand && (!draft.useLogo || brand.logo)) await checkBrand(brand);
          task.signal.throwIfAborted();
          const saved = await runCreative<string>("apply_watermark", {
            path, sourceHash: hash, settings: request.settings, target: targets[index],
          }, task.signal, progress => update(index, { progress }));
          update(index, { saved });
        } catch (e) { update(index, { message: task.signal.aborted ? "Canceled" : String(e) }); }
      }
      if (outcomes.every(row => row.saved)) setDirty(false);
    } finally { setController(undefined); }
  }

  function start(action: () => Promise<void>) {
    void track(action()).catch(e => { clearOutput(); setError(String(e)); });
  }

  return <ToolPanel
    presets={<Presets tool="watermark" disabled={busy || !photo} draft={{ ...draft, font }}
      apply={o => {
        setBrand(undefined);
        edit(o);
        setPreviewPaused(true);
      }} />}
    title="Watermark Studio" description="Add text or a logo to one or more images. Animated files use the first frame."
    busy={busy} error={error || invalid || current?.error}>
    <div className="tool-row">
      <button className="wwk-btn" disabled={busy} onClick={() =>
        void open(() => pickFile("Open image", "Images", images), "file", clearOutput)}>Open image</button>
      <button className="wwk-btn" disabled={busy} onClick={() => start(add)}>Add images</button>
      <button className="wwk-btn primary" disabled={busy || !current?.data} onClick={() => start(run)}>Export PNGs</button>
      {controller && <button className="wwk-btn" onClick={() => controller.abort()}>Cancel</button>}
    </div>
    {photo && <>
      <div className="tool-row">
        <BrandChoice tool="watermark" disabled={busy} apply={(kit, color, face) => {
          setBrand(kit);
          edit({ color, font: face?.name ?? "", useLogo: !!kit.logo, logo: kit.logo ?? undefined });
        }} />
        {brand && <>
          <span>{brand.name}{draft.logo && !brand.logo && " · Text only"}</span>
          <button className="wwk-btn sm" disabled={busy} onClick={() => {
            setBrand(undefined);
            edit({ font: "", color: initial.color, ...(brand.logo && { logo: undefined, useLogo: false }) });
          }}>Clear kit</button>
        </>}
      </div>
      <div className="tool-grid">
        <div className="tool-section">
          <div className="tool-row">
            <button className="wwk-btn" aria-pressed={!draft.useLogo} disabled={busy}
              onClick={() => edit({ useLogo: false })}>Text</button>
            <button className="wwk-btn" disabled={busy} onClick={() => start(chooseLogo)}>Choose logo</button>
            {draft.logo && <button className="wwk-btn" disabled={busy} aria-pressed={draft.useLogo}
              title={draft.logo.path} onClick={() => edit({ useLogo: true })}>{nameOf(draft.logo.path)}</button>}
          </div>
          {!draft.useLogo && <>
            <input className="wwk-input" aria-label="Watermark text" maxLength={80} value={draft.text}
              disabled={busy} onChange={e => edit({ text: e.target.value })} />
            <div className="tool-row">
              <select className="wwk-input" aria-label="Font" value={font} style={{ maxWidth: "100%", flex: "1 1 135px" }}
                disabled={busy || !fonts?.length} onChange={e => edit({ font: e.target.value })}>
                {fonts?.map(value => <option key={value}>{value}</option>)}
              </select>
              <input type="color" aria-label="Text color" value={draft.color}
                disabled={busy} onChange={e => edit({ color: e.target.value })} />
            </div>
          </>}
          <label className="tool-row">Placement
            <select className="wwk-input" value={draft.anchor} disabled={busy} onChange={e => edit({ anchor: e.target.value })}>
              {Object.entries(anchors).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
          <div className="tool-row">
            {controls.map(([key, label, min, max]) => <label key={key} className="tool-note" style={{ flex: "1 1 42%" }}>
              {label}
              <input className="wwk-input" type="number" min={min} max={max}
                value={draft[key]} style={{ display: "block", width: "100%" }}
                disabled={busy} onChange={e => edit({ [key]: e.target.value })} />
            </label>)}
          </div>
          <p className="tool-note">Width is relative to each image. Margins apply at anchored edges and shrink to fit.</p>
        </div>
        <figure className="tool-section">
          <figcaption>{nameOf(photo.path)} · {photo.width} × {photo.height}</figcaption>
          <div className="thumbnail-preview" style={{ background: "repeating-conic-gradient(var(--surface-3) 0 25%, var(--surface-1) 0 50%) 0 / 16px 16px" }}>
            {previewPaused && !invalid ? <button className="wwk-btn" onClick={() => setPreviewPaused(false)}>Preview watermark</button>
              : current?.data ? <img alt="Watermark preview" src={"data:image/png;base64," + current.data} />
              : <span className="tool-note">{current?.error || invalid ? "Preview unavailable" : "Preparing preview…"}</span>}
          </div>
        </figure>
      </div>
      <section className="tool-section" aria-label="Images">
        {queue.map(({ path }, index) => {
          const result = results[index];
          return <div className="tool-row" key={path}>
            <strong title={path}>{nameOf(path)}</strong>
            {queue.length > 1 && <button className="wwk-btn" disabled={busy || photo.path === path}
              aria-label={"Preview " + nameOf(path)} onClick={() => setSelected(path)}>Preview</button>}
            <button className="wwk-btn" disabled={busy} aria-label={"Remove " + nameOf(path)} onClick={() => {
              clearOutput();
              setQueue(queue.filter(item => item.path !== path));
              setDirty(queue.length > 1);
            }}>Remove</button>
            {result?.progress !== undefined ? <progress aria-label={nameOf(path)} value={result.progress} />
              : <span style={{ userSelect: "text" }}>{result?.saved || result?.message}</span>}
          </div>;
        })}
        {!busy && <SendTo source="watermark" paths={results.flatMap(row => row.saved ? [row.saved] : [])} />}
      </section>
    </>}
    <details><summary>Font library licenses</summary><pre>{licenses}</pre></details>
  </ToolPanel>;
}
