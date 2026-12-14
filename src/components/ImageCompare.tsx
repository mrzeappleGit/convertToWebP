import { Presets } from "../automation/Presets";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { readDocument } from "../documents";
import { invoke } from "../invoke";
import { images } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { usePending, useToolStatus } from "../workspace/session";
import { layoutPair, type Size } from "./compareGeometry";
import { pickFile, ToolPanel } from "./ToolPanel";

const slots = ["A", "B"] as const;
type Slot = typeof slots[number];
type Picture = Size & { path: string; name: string; url: string; bytes: number };
type Pair = Partial<Record<Slot, Picture>>;
const origin = { x: 0, y: 0 };

async function decode(path: string): Promise<Picture> {
  const bytes = await readDocument(path, 64 * 1024 * 1024);
  // Native header checks run on the same bytes. Only TIFF needs a PNG copy.
  const png = await invoke<ArrayBuffer>("prepare_comparison", bytes, { headers: {} });
  const url = URL.createObjectURL(new Blob([png.byteLength ? png : bytes.buffer as ArrayBuffer]));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return {
      path, name: path.split(/[\\/]/).pop()!, url, bytes: bytes.byteLength,
      width: image.naturalWidth, height: image.naturalHeight,
    };
  } catch {
    URL.revokeObjectURL(url);
    throw Error("The image could not be decoded.");
  }
}

function Comparison({ a, b, busy }: { a: Picture; b: Picture; busy: boolean }) {
  const [sideBySide, setSideBySide] = useState(false);
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [pan, setPan] = useState(origin);
  const [reveal, setReveal] = useState(50);
  const view = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const drag = useRef<{ id: number; divider: boolean; x: number; y: number } | null>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setSize({ width, height }));
    observer.observe(view.current!);
    return () => observer.disconnect();
  }, []);

  const rects = layoutPair(a, b, { width: size.width / (sideBySide ? 2 : 1), height: size.height }, fit);
  const delta = b.bytes - a.bytes;
  const difference = Math.abs(delta).toLocaleString() + (Math.abs(delta) === 1 ? " byte" : " bytes");
  function reset() {
    setZoom(100);
    setPan(origin);
    setReveal(50);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    if (start.divider) {
      const bounds = event.currentTarget.getBoundingClientRect();
      setReveal(Math.max(0, Math.min(100, Math.round(100 * (event.clientX - bounds.left) / bounds.width))));
    } else {
      setPan({ x: event.clientX - start.x, y: event.clientY - start.y });
    }
  }

  return <>
    <div className="tool-row">
      <Presets tool="compare" disabled={busy} draft={{ sideBySide, fit }}
        apply={o => {
          setSideBySide(o.sideBySide);
          setFit(o.fit);
          reset();
        }} />
      <strong>{delta ? "B is " + difference + (delta < 0 ? " smaller" : " larger")
        : "Same file size"}</strong>
      <label><input type="checkbox" checked={sideBySide}
        onChange={event => setSideBySide(event.target.checked)} /> Side by side</label>
      <select className="wwk-input" aria-label="Image scale" value={fit ? "fit" : "original"}
        onChange={event => { setFit(event.target.value === "fit"); reset(); }}>
        <option value="fit">Fit each</option>
        <option value="original">Original scale</option>
      </select>
      <label className="tool-row">Zoom
        <input type="range" min="10" max="800" step="10" aria-label="Zoom" value={zoom}
          onChange={event => setZoom(Number(event.target.value))} /> {zoom}%
      </label>
      <button className="wwk-btn sm" onClick={reset}>Reset view</button>
    </div>
    <div ref={view} role="region" aria-label="Image preview" tabIndex={0} className="compare-view"
      onKeyDown={event => {
        if (event.target !== event.currentTarget) return;
        const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
        const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
        if (dx || dy) {
          event.preventDefault();
          setPan({ x: pan.x + dx * 20, y: pan.y + dy * 20 });
        }
      }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        const divider = (event.target as Element).getAttribute("role") === "slider";
        drag.current = { id: event.pointerId, divider, x: event.clientX - pan.x, y: event.clientY - pan.y };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}>
      {[a, b].map((image, i) => (
        <div key={slots[i]} style={{
          position: "absolute", top: 0, bottom: 0, overflow: "hidden",
          left: sideBySide && i ? "50%" : 0, width: sideBySide ? "50%" : "100%",
          clipPath: sideBySide ? undefined : i ? "inset(0 0 0 " + reveal + "%)" : "inset(0 " + (100 - reveal) + "% 0 0)",
        }}>
          <img src={image.url} draggable={false} alt={slots[i] + ": " + image.name} style={{
            position: "absolute", ...rects[i], maxWidth: "none",
            transform: "translate(" + pan.x + "px, " + pan.y + "px) scale(" + zoom / 100 + ")",
          }} />
        </div>
      ))}
      {!sideBySide && <div role="slider" tabIndex={0} className="compare-divider" aria-label="Reveal A"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={reveal} style={{ left: reveal + "%" }}
        onKeyDown={event => {
          const values: Record<string, number> = {
            ArrowRight: reveal + 1, ArrowUp: reveal + 1, ArrowLeft: reveal - 1, ArrowDown: reveal - 1,
            Home: 0, End: 100, PageUp: reveal + 10, PageDown: reveal - 10,
          };
          if (Object.hasOwn(values, event.key)) {
            event.preventDefault();
            setReveal(Math.max(0, Math.min(100, values[event.key])));
          }
        }} />}
    </div>
    <p className="tool-note">Drag the preview or use the arrow keys to pan both images.
      {!sideBySide && " Drag the divider or focus it and press the arrow keys to reveal A or B."}</p>
  </>;
}

export function ImageCompare() {
  const [pair, setPair] = useState<Pair>({});
  const current = useRef<Pair>({});
  const revision = useRef({ A: 0, B: 0 });
  const [incoming, setIncoming] = useState<Slot>("A");
  const target = useRef<Slot | null>(null);
  const [busy, track] = usePending();
  useToolStatus(busy, false);

  useEffect(() => {
    const versions = revision.current;
    return () => {
      for (const slot of slots) {
        versions[slot]++;
        const picture = current.current[slot];
        if (picture) URL.revokeObjectURL(picture.url);
      }
    };
  }, []);

  const select = useInputLoader(async ({ path }) => {
    const slot = target.current ?? incoming;
    const token = ++revision.current[slot];
    const picture = await track(decode(path));
    if (token !== revision.current[slot]) {
      URL.revokeObjectURL(picture.url);
      throw Error("The image selection was superseded.");
    }
    const old = current.current[slot];
    current.current = { ...current.current, [slot]: picture };
    setPair(current.current);
    if (old) URL.revokeObjectURL(old.url);
  });

  async function browse(slot: Slot) {
    target.current = slot;
    try {
      await select(() => pickFile("Open " + slot, "Images", images), "file");
    } finally {
      target.current = null;
    }
  }

  return <ToolPanel title="Image Comparison" busy={busy}
    description="Open two images up to 64 MiB each. Choose A or B for incoming files from Send to.">
    <div className="compare-inputs">
      {slots.map(slot => {
        const picture = pair[slot];
        return <div className="tool-row" key={slot}>
          <button className="wwk-btn" disabled={busy} onClick={() => void browse(slot)}>Open {slot}</button>
          {picture && <div title={picture.path}>
            <strong>{picture.name}</strong>
            <p className="tool-note">{picture.width} × {picture.height} · {picture.bytes.toLocaleString()} bytes</p>
          </div>}
        </div>;
      })}
      <label className="tool-row">Incoming files
        <select aria-label="Incoming files" className="wwk-input" disabled={busy} value={incoming}
          onChange={event => setIncoming(event.target.value as Slot)}>
          <option>A</option>
          <option>B</option>
        </select>
      </label>
      <button className="wwk-btn sm" disabled={busy || (!pair.A && !pair.B)} onClick={() => {
        current.current = { A: pair.B, B: pair.A };
        setPair(current.current);
      }}>Swap sides</button>
    </div>
    {pair.A && pair.B && <Comparison a={pair.A} b={pair.B} busy={busy} />}
  </ToolPanel>;
}
