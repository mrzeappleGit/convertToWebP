import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { invoke } from "../invoke";
import { images } from "../workspace/catalog";
import { useOfferColor } from "../workspace/colorTransfer";
import { useInputLoader } from "../workspace/inputs";
import { usePending, useTool, useToolStatus } from "../workspace/session";
import { channels } from "./colors";
import { copyText, pickFile, ToolPanel } from "./ToolPanel";
import "../styles/color-tools.css";

type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Monitor = Point & Size & { scale: number; png: string; path?: string };
type Selection = Point & { monitor: Monitor };
const hex = (rgb: number[]) => "#" + rgb.map(c => c.toString(16).padStart(2, "0")).join("").toUpperCase();

// eslint-disable-next-line react-refresh/only-export-components -- pixel format shared with tests
export function sample({ width, height, data }: Pick<ImageData, "width" | "height" | "data">, x: number, y: number) {
  if (x < 0 || x >= width || y < 0 || y >= height) throw Error("Pixel outside the image.");
  const start = (y * width + x) * 4;
  return hex([data[start], data[start + 1], data[start + 2]]);
}

function formats(color: string) {
  const rgb = channels(color);
  const [r, g, b] = rgb.map(c => c / 255);
  const high = Math.max(r, g, b), low = Math.min(r, g, b), range = high - low;
  const light = (high + low) / 2;
  const saturation = range ? range / (1 - Math.abs(2 * light - 1)) : 0;
  const hue = !range ? 0 : high === r ? (g - b) / range : high === g ? 2 + (b - r) / range : 4 + (r - g) / range;
  return {
    HEX: color, RGB: "rgb(" + rgb.join(", ") + ")",
    HSL: `hsl(${Math.round(60 * hue + 360) % 360}, ${Math.round(saturation * 100)}%, ${Math.round(light * 100)}%)`,
  };
}

function center(monitor: Monitor): Selection {
  return { monitor, x: Math.floor(monitor.width / 2), y: Math.floor(monitor.height / 2) };
}

const arrows: Record<string, number[]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
const clamp = (n: number, size: number) => Math.min(size - 1, Math.max(0, Math.floor(n)));
const zoom = 12;

export function ScreenPicker() {
  const active = useTool()?.active ?? true;
  const { offerColor, cancelOffer } = useOfferColor();
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [generation, setGeneration] = useState(0);
  const [selection, setSelection] = useState<Selection>();
  const [color, setColor] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [pending, track] = usePending();
  const revision = useRef(0);
  const image = useRef<HTMLImageElement>(null);
  const surface = useRef<HTMLButtonElement>(null);
  const loaded = useRef<Monitor | undefined>(undefined);
  const monitor = selection?.monitor;
  const busy = capturing || pending;
  useToolStatus(busy, false);

  const resetResult = useCallback(() => {
    cancelOffer();
    revision.current++;
    setColor("");
    setError("");
    setFeedback("");
  }, [cancelOffer]);

  const cancel = useCallback(() => {
    resetResult();
    loaded.current = undefined;
    setSelection(undefined);
    setMonitors([]);
  }, [resetResult]);

  useEffect(() => {
    if (!active || (!capturing && !monitor)) return;
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && !document.querySelector('[aria-modal="true"]')) {
        cancel();
      }
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [active, capturing, monitor, cancel]);

  useEffect(() => { if (active && monitor) surface.current?.focus(); }, [active, monitor]);

  async function capture() {
    resetResult();
    const id = revision.current;
    setCapturing(true);
    try {
      const result = await invoke<{ monitors: Monitor[] }>("capture_display");
      if (id !== revision.current) return;
      if (!result) throw Error("Desktop capture is unavailable.");
      if (!result.monitors.length) return cancel();
      loaded.current = undefined;
      setGeneration(id);
      setMonitors(result.monitors);
      setSelection(center(result.monitors[0]));
    } catch (e) {
      if (id === revision.current) setError(String(e) + " Try opening a screenshot instead.");
    } finally {
      setCapturing(false);
    }
  }

  const open = useInputLoader(async ({ path }) => {
    resetResult();
    const id = revision.current;
    const art = await invoke<Size & { preview: string }>("inspect_art", { path });
    if (id !== revision.current) throw Error("Sampling canceled.");
    const file = { ...art, png: art.preview, path, x: 0, y: 0, scale: 1 };
    const point = center(file);
    const rgb = await invoke<number[]>("sample_pixel", { path, x: point.x, y: point.y });
    if (id !== revision.current) throw Error("Sampling canceled.");
    loaded.current = undefined;
    setGeneration(id);
    setMonitors([file]);
    setSelection(point);
    setColor(hex(rgb));
  });

  function readDesktop({ x, y }: Point) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d");
      if (!context || !image.current) throw Error("Cannot read this display.");
      context.drawImage(image.current, x, y, 1, 1, 0, 0, 1, 1);
      setColor(sample(context.getImageData(0, 0, 1, 1), 0, 0));
    } catch (e) { setError(String(e)); }
  }

  // Coalesce arrow repeats and drags. At most one full-resolution file decode
  // is in flight, and a superseded result can never publish a color.
  const decoding = useRef(Promise.resolve());
  function move(x: number, y: number) {
    if (!monitor || busy || (!monitor.path && loaded.current !== monitor)) return;
    const point = { monitor, x: clamp(x, monitor.width), y: clamp(y, monitor.height) };
    resetResult();
    setSelection(point);
    if (!monitor.path) return readDesktop(point);
    const id = revision.current;
    const path = monitor.path;
    decoding.current = decoding.current.then(async () => {
      if (id !== revision.current) return;
      try {
        const rgb = await invoke<number[]>("sample_pixel", { path, x: point.x, y: point.y });
        if (id === revision.current) setColor(hex(rgb));
      } catch (e) { if (id === revision.current) setError(String(e)); }
    });
  }

  function pointAt(event: MouseEvent) {
    if (!monitor || !image.current) return;
    const rect = image.current.getBoundingClientRect();
    // The image represents physical pixels. CSS scaling and per-monitor DPI
    // are both already accounted for by this rectangle.
    move((event.clientX - rect.left) * monitor.width / rect.width, (event.clientY - rect.top) * monitor.height / rect.height);
  }

  function nudge(event: KeyboardEvent) {
    const delta = arrows[event.key];
    if (!delta || !selection) return;
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    move(selection.x + delta[0] * step, selection.y + delta[1] * step);
  }

  async function copy(value: string) {
    const id = revision.current;
    try {
      await track(copyText(value));
      if (id === revision.current) setFeedback("Copied " + value);
    } catch (e) { if (id === revision.current) setError(String(e)); }
  }

  return (
    <ToolPanel title="Screen Color Picker" description="Capture a still of all displays or open a screenshot. Click or drag to sample. Use arrows for one pixel, Shift for ten and Escape to clear." busy={busy} error={error}>
      <div className="tool-row">
        <button className="wwk-btn primary" disabled={busy} onClick={capture}>Capture desktop</button>
        <button className="wwk-btn" disabled={busy} onClick={() => void open(() => pickFile("Open screenshot", "Images", images), "file", resetResult)}>Open screenshot</button>
        {monitors.length > 1 && <select className="wwk-input" aria-label="Display" disabled={busy}
          value={monitors.indexOf(monitor!)} onChange={event => {
            resetResult();
            loaded.current = undefined;
            setSelection(center(monitors[Number(event.target.value)]));
          }}>
          {monitors.map((m, i) => <option key={i} value={i}>Display {i + 1} · {m.width} × {m.height} · {Math.round(m.scale * 100)}%</option>)}
        </select>}
        {(selection || capturing) && <button className="wwk-btn" onClick={cancel}>Cancel</button>}
      </div>
      {selection && monitor && <div className="picker-layout">
        <button type="button" className="picker-surface" ref={surface} aria-label="Sample pixel"
          style={{ width: `min(100%, ${54 * monitor.width / monitor.height}vh)`, aspectRatio: monitor.width / monitor.height }}
          onKeyDown={nudge} onClick={event => {
            if (event.detail === 0 && !event.clientX && !event.clientY) move(selection.x, selection.y);
            else pointAt(event);
          }} onPointerMove={event => { if (event.buttons === 1) pointAt(event); }}>
          <img ref={image} key={generation + "-" + monitors.indexOf(monitor)} src={monitor.png} alt="Sampling preview" draggable={false}
            onLoad={() => {
              loaded.current = monitor;
              if (!monitor.path && !busy) readDesktop(selection);
            }}
            onError={() => { resetResult(); setError("Could not display the preview. Open a screenshot to try again."); }} />
          <span style={{ left: (selection.x + .5) / monitor.width * 100 + "%", top: (selection.y + .5) / monitor.height * 100 + "%" }} />
        </button>
        <section className="tool-section" aria-label="Selected pixel">
          <div className="tool-row">
            <div className="picker-lens" aria-hidden="true">
              <img src={monitor.png} alt="" style={{ width: monitor.width * zoom, height: monitor.height * zoom,
                left: 48 - selection.x * zoom, top: 48 - selection.y * zoom }} />
              <span style={{ background: color }} />
            </div>
            <span className="mono">X {monitor.x + selection.x} · Y {monitor.y + selection.y}</span>
          </div>
          {color && <>
            {Object.entries(formats(color)).map(([name, value]) => <div className="color-toolbar" key={name}>
              <code>{value}</code><button disabled={busy} className="wwk-btn" onClick={() => void copy(value)}>Copy {name}</button>
            </div>)}
            <button className="wwk-btn" disabled={busy} onClick={() => void track(offerColor(color))}>Send to Contrast Checker</button>
          </>}
          {feedback && <p role="status">{feedback}</p>}
        </section>
      </div>}
    </ToolPanel>
  );
}
