import { Presets } from "../automation/Presets";
import { BrandChoice } from "../automation/BrandKits";
import { checkBrand, type BrandFont, type BrandSnapshot } from "../automation/brand";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { invoke } from "../invoke";
import { publishDocument, readDocument } from "../documents";
import { images } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { useGuard, usePending, useTool, useToolStatus } from "../workspace/session";
import { bounds, flattenImage, surface, type Mark, type Point } from "./annotations";
import { pickFile, savePath, ToolPanel } from "./ToolPanel";

type Monitor = { width: number; height: number };
type Annotation = Mark & { brand?: BrandSnapshot };
type Shot = { name: string; source: ImageData; preview: ImageData; history: Annotation[]; index: number };
const limit = 64 * 1024 * 1024;
const tools = { arrow: "Arrow", rectangle: "Rectangle", text: "Label", blur: "Blur (cosmetic)", redact: "Redact" };

async function decode(bytes: Uint8Array) {
  // Validate the exact raster snapshot before decoding, including TIFF conversion.
  const png = await invoke<ArrayBuffer>("prepare_comparison", bytes, { headers: {} });
  const image = await createImageBitmap(new Blob([png.byteLength ? png : bytes.buffer as ArrayBuffer]));
  try {
    const context = surface(image.width, image.height);
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height);
  } finally {
    image.close();
  }
}

async function verifyMarks(marks: Annotation[]) {
  for (const kit of new Set(marks.map(mark => mark.brand))) {
    if (kit) await checkBrand(kit);
  }
}

async function composite(source: ImageData, marks: Mark[]) {
  if (!marks.length) return source;
  if (typeof Worker === "undefined") return flattenImage(source, marks);
  const worker = new Worker(new URL("./annotations.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<ImageData>((resolve, reject) => {
      worker.onmessage = event => resolve(event.data);
      worker.onerror = event => reject(Error(event.message || "Could not render annotations."));
      worker.postMessage({ source, marks });
    });
  } finally {
    worker.terminate();
  }
}

type ViewProps = {
  picture: ImageData | Monitor;
  display?: () => string;
  disabled: boolean;
  action: Mark["kind"] | "capture";
  apply: (from: Point, to: Point, image: HTMLImageElement | null) => void;
  undo: (delta: number) => void;
};

function View({ picture, display, disabled, action, apply, undo }: ViewProps) {
  const { width, height } = picture;
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(100);
  const [point, setPoint] = useState<Point>({ x: Math.floor(width / 2), y: Math.floor(height / 2) });
  const [start, setStart] = useState<Point>();
  const [focused, setFocused] = useState(false);
  const pointer = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if ("data" in picture) canvas.current!.getContext("2d")!.putImageData(picture, 0, 0);
    else if (display) {
      const element = image.current!;
      element.src = display();
      return () => element.removeAttribute("src");
    }
  }, [picture, display]);
  useLayoutEffect(() => {
    if (focused && pointer.current === undefined) cursor.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [point, focused]);

  function clamp(x: number, y: number) {
    return { x: Math.max(0, Math.min(width - 1, Math.floor(x))), y: Math.max(0, Math.min(height - 1, Math.floor(y))) };
  }
  function position(e: PointerEvent) {
    const box = e.currentTarget.getBoundingClientRect();
    return clamp((e.clientX - box.left) * width / box.width, (e.clientY - box.top) * height / box.height);
  }
  function cancel() {
    pointer.current = undefined;
    setStart(undefined);
  }
  function key(e: KeyboardEvent) {
    if (disabled) return;
    const step = e.shiftKey ? 10 : 1;
    if (e.key === "Escape") cancel();
    else if (pointer.current !== undefined) return;
    else if (e.key === "ArrowLeft") setPoint(clamp(point.x - step, point.y));
    else if (e.key === "ArrowRight") setPoint(clamp(point.x + step, point.y));
    else if (e.key === "ArrowUp") setPoint(clamp(point.x, point.y - step));
    else if (e.key === "ArrowDown") setPoint(clamp(point.x, point.y + step));
    else if (e.key === "Enter" || e.key === " ") {
      if (start || action === "text") {
        apply(start ?? point, point, image.current);
        cancel();
      } else setStart(point);
    } else if (action !== "capture" && (e.ctrlKey || e.metaKey) && ["z", "y"].includes(e.key.toLowerCase())) {
      cancel();
      undo(e.shiftKey || e.key.toLowerCase() === "y" ? 1 : -1);
    } else return;
    e.preventDefault();
  }
  const area = bounds(start ?? point, point);
  return <>
    <div className="tool-row">
      <label className="tool-row">Zoom
        <select className="wwk-input" value={zoom} onChange={e => setZoom(Number(e.target.value))}>
          {[100, 200, 400, 800, 1600].map(n => <option value={n} key={n}>{n === 100 ? "Fit" : n + "%"}</option>)}
        </select>
      </label>
      <span className="tool-note">{width} × {height} px · {point.x}, {point.y}
        {start && ` · ${area.width} × ${area.height} selected`}</span>
    </div>
    <div style={{ overflow: "auto", maxHeight: "46vh", background: "var(--bg)" }}>
      <div tabIndex={0} aria-label={action === "capture" ? "Capture preview" : "Screenshot preview"}
        style={{ position: "relative", marginInline: "auto", overflow: "hidden", cursor: "crosshair", touchAction: "none",
          outlineOffset: -2, width: `min(${zoom}%, ${44 * width / height * zoom / 100}vh)`,
          background: "repeating-conic-gradient(var(--surface-3) 0 25%, var(--surface-1) 0 50%) 0 / 16px 16px" }}
        onKeyDown={key} onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); cancel(); }}
        onPointerDown={e => {
          if (disabled || e.button !== 0 || pointer.current !== undefined) return;
          e.currentTarget.focus({preventScroll: true});
          pointer.current = e.pointerId ?? 0;
          e.currentTarget.setPointerCapture(pointer.current);
          setStart(position(e));
          setPoint(position(e));
        }}
        onPointerMove={e => { if (pointer.current === (e.pointerId ?? 0)) setPoint(position(e)); }}
        onPointerCancel={cancel} onLostPointerCapture={cancel}
        onPointerUp={e => {
          if (!start || pointer.current !== (e.pointerId ?? 0)) return;
          if (!disabled) apply(start, position(e), image.current);
          cancel();
        }}>
        {display
          ? <img ref={image} alt="" draggable={false} style={{ display: "block", width: "100%" }} />
          : <canvas ref={canvas} width={width} height={height} style={{ display: "block", width: "100%" }} />}
        {start && <div aria-hidden="true" style={{
          position: "absolute", pointerEvents: "none", outline: "1px dashed white", boxShadow: "0 0 0 1px black",
          background: action === "redact" ? "black" : "#4477dd33",
          left: area.x * 100 / width + "%", top: area.y * 100 / height + "%",
          width: area.width * 100 / width + "%", height: area.height * 100 / height + "%",
        }} />}
        {focused && <div ref={cursor} aria-hidden="true" style={{
          position: "absolute", pointerEvents: "none", border: "1px solid white", boxShadow: "0 0 0 1px black",
          left: (point.x + 0.5) * 100 / width + "%", top: (point.y + 0.5) * 100 / height + "%",
          width: 8, height: 8, transform: "translate(-50%, -50%)",
        }} />}
      </div>
    </div>
    <p className="tool-note">{action === "text" ? "Click to place a label." : "Drag to select endpoints."} Or focus the preview,
      move with arrows (Shift for 10 px) and press Enter {action === "text" ? "to place" : "at each end"}.</p>
  </>;
}

export function Screenshot() {
  const [shot, setShot] = useState<Shot>();
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  // Keep full monitor data out of React state, including prior render snapshots.
  const frames = useRef<string[]>([]);
  const [monitor, setMonitor] = useState(0);
  const currentFrame = useCallback(() => frames.current[monitor], [monitor]);
  const [kind, setKind] = useState<Mark["kind"]>("arrow");
  const [color, setColor] = useState("#ff4136");
  const [brand, setBrand] = useState<BrandSnapshot>();
  const [font, setFont] = useState<BrandFont>();
  const [label, setLabel] = useState("");
  const [size, setSize] = useState(4);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [copied, setCopied] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, track] = usePending();
  const active = useTool()?.active ?? true;
  const guard = useGuard();
  const version = useRef(0);
  const capturing = monitors.length > 0;
  useToolStatus(busy || capturing, dirty);
  useEffect(() => () => { version.current++; frames.current = []; }, []);

  function releaseCapture() {
    frames.current = [];
    setMonitors([]);
  }

  function clearOutput() {
    setError("");
    setSaved("");
    setCopied(false);
  }
  function fail(e: unknown) {
    clearOutput();
    setError(String(e));
  }
  function load(name: string, source: ImageData, unsaved: boolean) {
    clearOutput();
    setLabel("");
    setDirty(unsaved);
    setShot({ name, source, preview: source, history: [], index: 0 });
  }
  const select = useInputLoader(async ({ path }) => {
    const id = ++version.current;
    clearOutput();
    const image = await track(readDocument(path, limit).then(decode));
    if (id !== version.current) throw Error("The image selection changed.");
    load(path.split(/[\\/]/).pop()!, image, false);
  });

  async function acquire(mode: "paste" | "capture", file?: Blob) {
    if (busy || capturing || !await guard("replace", "screenshot")) return;
    const id = ++version.current;
    async function run() {
      if (mode === "capture") {
        const display = await invoke<{ monitors: (Monitor & { png: string })[] }>("capture_display");
        if (id !== version.current || !display.monitors.length) return;
        frames.current = display.monitors.map(m => m.png);
        setMonitor(0);
        setMonitors(display.monitors.map(({ width, height }) => ({ width, height })));
        return;
      }
      if (!file) {
        const items = await navigator.clipboard.read();
        const item = items.find(i => i.types.includes("image/png"));
        if (!item) throw Error("Copy an image first or paste with Ctrl+V.");
        file = await item.getType("image/png");
      }
      if (file.size > limit) throw Error("Paste an image up to 64 MiB.");
      const source = await decode(new Uint8Array(await file.arrayBuffer()));
      if (id === version.current) load("Pasted image", source, true);
    }
    try { await track(run()); }
    catch (e) { if (id === version.current) fail(e); }
  }

  useEffect(() => {
    if (!active) return;
    function paste(event: ClipboardEvent) {
      if (event.defaultPrevented || document.querySelector('dialog[open], [aria-modal="true"]')) return;
      const file = Array.from(event.clipboardData?.files ?? []).find(file => file.type.startsWith("image/"));
      if (file) { event.preventDefault(); void acquire("paste", file); }
    }
    function cancel(event: globalThis.KeyboardEvent) {
      if (capturing && event.key === "Escape") releaseCapture();
    }
    window.addEventListener("paste", paste);
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("paste", paste);
      window.removeEventListener("keydown", cancel);
    };
  });

  function crop(from: Point, to: Point, image: HTMLImageElement | null) {
    try {
      const { x, y, width, height } = bounds(from, to);
      const context = surface(width, height);
      if (!image?.naturalWidth) throw Error("Could not read the screen capture.");
      context.drawImage(image, x, y, width, height, 0, 0, width, height);
      load("Captured region", context.getImageData(0, 0, width, height), true);
    } catch (e) { fail(e); }
    finally { releaseCapture(); }
  }

  async function revise(index: number, mark?: Annotation) {
    if (!shot || busy || index < 0 || (!mark && index > shot.history.length)) return;
    // A previous save can still contain pixels this revision will redact.
    clearOutput();
    const id = ++version.current;
    const history = mark ? [...shot.history.slice(0, shot.index), mark] : shot.history;
    try {
      const preview = await track(composite(shot.source, history.slice(0, index)));
      if (id !== version.current) return;
      setShot({ ...shot, preview, history, index });
      setDirty(true);
    } catch (e) { fail(e); }
  }

  function annotate(from: Point, to: Point) {
    if (!shot) return;
    let mark: Annotation;
    if (kind === "text") {
      if (!label.trim()) { setError("Type a label before placing it."); return; }
      mark = { kind, from, text: label, color, font: font ? JSON.stringify(font.family) : "sans-serif",
        style: font?.style, weight: font?.weight, size: size * 6, brand };
    } else if (kind === "redact" || kind === "blur") mark = { kind, from, to };
    else mark = { kind, from, to, size, color, brand };
    void revise(shot.index + 1, mark);
  }

  async function output(copy: boolean) {
    if (!shot || busy) return;
    const id = version.current;
    try {
      const path = copy ? null : await savePath("screenshot.png", "png");
      if ((!copy && !path) || id !== version.current) return;
      if (path && !/\.png$/i.test(path)) throw Error("Use a .png filename.");
      setError("");
      setCopied(false);
      const { preview } = shot;
      const context = surface(preview.width, preview.height);
      context.putImageData(preview, 0, 0);
      const blob = await context.canvas.convertToBlob({ type: "image/png" });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      // A missing asset blocks publication but must never block undo.
      await verifyMarks(shot.history.slice(0, shot.index));
      if (id !== version.current) return;
      if (path) {
        const actual = await publishDocument(path, bytes);
        if (id !== version.current) return;
        setSaved(actual);
        setDirty(false);
      } else {
        await invoke("copy_png", bytes, { headers: {} });
        if (id === version.current) setCopied(true);
      }
    } catch (e) { if (id === version.current) fail(e); }
  }

  return <ToolPanel
    presets={<Presets tool="screenshot" disabled={busy || capturing} draft={{ kind, color, size }}
      apply={o => {
        setBrand(undefined);
        setFont(undefined);
        setKind(o.kind);
        setColor(o.color);
        setSize(o.size);
      }} />}
    title="Screenshot Editor" busy={busy} error={error}
    description="Open an image, paste with Ctrl+V or capture part of a display. Animated files use the first frame.">
    {capturing ? <>
      <div className="tool-row">
        <label className="tool-row">Display
          <select className="wwk-input" value={monitor} onChange={e => setMonitor(Number(e.target.value))}>
            {monitors.map((m, i) => <option key={i} value={i}>{i + 1} · {m.width} × {m.height}</option>)}
          </select>
        </label>
        <button className="wwk-btn" onClick={releaseCapture}>Cancel capture</button>
      </div>
      <View key={monitor} picture={monitors[monitor]} display={currentFrame}
        action="capture" disabled={busy} apply={crop} undo={() => {}} />
    </> : <>
      <div className="tool-row">
        <button className="wwk-btn" disabled={busy}
          onClick={() => void select(() => pickFile("Open image", "Images", images), "file", clearOutput)}>Open image</button>
        <button className="wwk-btn" disabled={busy} onClick={() => void acquire("paste")}>Paste image</button>
        <button className="wwk-btn" disabled={busy} onClick={() => void acquire("capture")}>Capture region</button>
        {shot && <strong>{shot.name}</strong>}
      </div>
      {shot && <>
        <div className="tool-row">
          <BrandChoice tool="screenshot" disabled={busy} apply={(kit, color, face) => {
            setBrand(kit);
            setColor(color);
            setFont(face);
          }} />
          {brand && <>
            <span>{brand.name} · New annotations</span>
            <button className="wwk-btn sm" disabled={busy} onClick={() => {
              setBrand(undefined);
              setFont(undefined);
              setColor("#ff4136");
            }}>Clear kit</button>
          </>}
        </div>
        <div className="tool-row">
          {(Object.keys(tools) as Mark["kind"][]).map(id => <button key={id} aria-pressed={kind === id}
            className={kind === id ? "wwk-btn primary" : "wwk-btn"} disabled={busy}
            onClick={() => setKind(id)}>{tools[id]}</button>)}
          <button className="wwk-btn" disabled={busy || !shot.index} onClick={() => void revise(shot.index - 1)}>Undo</button>
          <button className="wwk-btn" disabled={busy || shot.index === shot.history.length}
            onClick={() => void revise(shot.index + 1)}>Redo</button>
        </div>
        <div className="tool-row">
          {kind === "text" && <input className="wwk-input" aria-label="Label text" placeholder="Label text"
            value={label} onChange={e => setLabel(e.target.value)} />}
          {kind !== "redact" && kind !== "blur" && <>
            <label className="tool-row">Color <input type="color" value={color} onChange={e => setColor(e.target.value)} /></label>
            <label className="tool-row">Size <input type="range" min="1" max="16" value={size}
              onChange={e => setSize(Number(e.target.value))} />{kind === "text" ? size * 6 : size} px</label>
          </>}
          <span className="tool-note">Blur is cosmetic. Redact permanently covers pixels in copies and exports.</span>
        </div>
        <View key={shot.name + ":" + shot.source.width + "x" + shot.source.height}
          picture={shot.preview} action={kind} disabled={busy} apply={annotate}
          undo={delta => void revise(shot.index + delta)} />
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy} onClick={() => void track(output(true))}>Copy PNG</button>
          <button className="wwk-btn primary" disabled={busy} onClick={() => void track(output(false))}>Save PNG</button>
          {copied && <span role="status">PNG copied</span>}
        </div>
        {saved && <SendTo source="screenshot" paths={[saved]} />}
      </>}
    </>}
  </ToolPanel>;
}
