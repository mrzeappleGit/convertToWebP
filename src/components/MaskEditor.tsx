import { useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type Ref } from "react";
import { encodeBytes } from "./base64Text";

type Point = { x: number; y: number };
type Props = {
  ref: Ref<{ encode: () => string }>;
  image: ImageData;
  alpha?: Uint8Array;
  disabled: boolean;
  changed(): void;
  size: number;
  setSize(size: number): void;
  background: keyof typeof backgrounds;
  setBackground(background: keyof typeof backgrounds): void;
};

const backgrounds = {
  checker: "repeating-conic-gradient(#aaa 0 25%, #eee 0 50%) 0 / 18px 18px",
  light: "#fff",
  dark: "#141414",
};

// Work in source pixels, never sample the canvas. Canvas premultiplication can
// lose colors and fine edge values when a previously erased pixel is restored.
class Brush {
  pixels: ImageData;
  mask: Uint8Array;
  history: Uint8Array[] = [];
  last?: Point;
  pointer?: number;

  constructor(image: ImageData, alpha: Uint8Array) {
    this.pixels = new ImageData(image.data.slice(), image.width, image.height);
    this.mask = alpha.slice();
  }

  draw(canvas: HTMLCanvasElement) {
    for (let i = 0; i < this.mask.length; i++) this.pixels.data[4 * i + 3] = this.mask[i];
    canvas.getContext("2d")!.putImageData(this.pixels, 0, 0);
  }

  begin() {
    const limit = Math.min(24, Math.floor(64 * 1024 * 1024 / this.mask.length));
    if (this.history.length >= limit) this.history.shift();
    this.history.push(this.mask.slice());
    this.last = undefined;
  }

  paint(canvas: HTMLCanvasElement, point: Point, source: ImageData, diameter: number, restore: boolean) {
    const { width, height } = source;
    const radius = (diameter - 1) / 2;
    const from = this.last ?? point;
    const dx = point.x - from.x, dy = point.y - from.y;
    const distance = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(distance / Math.max(1, radius / 2)));
    for (let step = 1; step <= steps; step++) {
      const offset = diameter % 2 === 0 ? 0.5 : 0;
      const cx = Math.round(from.x + dx * step / steps) + offset;
      const cy = Math.round(from.y + dy * step / steps) + offset;
      for (let y = Math.max(0, Math.ceil(cy - radius)); y <= Math.min(height - 1, cy + radius); y++) {
        const span = Math.sqrt((diameter / 2) ** 2 - (cy - y) ** 2);
        for (let x = Math.max(0, Math.ceil(cx - span)); x <= Math.min(width - 1, cx + span); x++) {
          const i = y * width + x;
          this.mask[i] = restore ? source.data[4 * i + 3] : 0;
          this.pixels.data[4 * i + 3] = this.mask[i];
        }
      }
    }
    this.last = point;
    const pad = Math.ceil(diameter / 2);
    canvas.getContext("2d")!.putImageData(this.pixels, 0, 0,
      Math.min(from.x, point.x) - pad, Math.min(from.y, point.y) - pad,
      Math.abs(dx) + 2 * pad + 1, Math.abs(dy) + 2 * pad + 1);
  }
}

export function MaskEditor({ ref, image, alpha, disabled, changed, size, setSize, background, setBackground }: Props) {
  const { width, height } = image;
  const canvas = useRef<HTMLCanvasElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const followKey = useRef(false);
  const brush = useRef<Brush | null>(null);
  const [undoable, setUndoable] = useState(false);
  const [restore, setRestore] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [position, setPosition] = useState({ x: Math.floor(width / 2), y: Math.floor(height / 2) });
  const [show, setShow] = useState(false);

  useLayoutEffect(() => {
    if (alpha) {
      brush.current = new Brush(image, alpha);
      brush.current.draw(canvas.current!);
    } else {
      brush.current = null;
      canvas.current!.getContext("2d")!.putImageData(image, 0, 0);
    }
  }, [image, alpha]);
  useLayoutEffect(() => {
    if (followKey.current) cursor.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    followKey.current = false;
  }, [position, show]);
  useImperativeHandle(ref, () => ({ encode: () => encodeBytes(brush.current!.mask) }), []);

  function undo() {
    const edit = brush.current;
    if (!edit || disabled || edit.pointer !== undefined) return;
    const before = edit.history.pop();
    if (!before) return;
    edit.mask = before;
    edit.draw(canvas.current!);
    setUndoable(edit.history.length > 0);
    changed();
  }

  function paint(point: Point, start: boolean) {
    const edit = brush.current!;
    if (start) {
      edit.begin();
      setUndoable(true);
      changed();
    }
    edit.paint(canvas.current!, point, image, size, restore);
  }

  function move(event: PointerEvent<HTMLCanvasElement>, start: boolean) {
    followKey.current = false;
    const edit = brush.current;
    if (disabled || !edit) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const point = {
      x: Math.floor((event.clientX - rect.left) * width / rect.width),
      y: Math.floor((event.clientY - rect.top) * height / rect.height),
    };
    if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) {
      edit.last = undefined;
      setShow(false);
      return;
    }
    setPosition(point);
    setShow(true);
    const pointer = event.pointerId ?? 0;
    if (start && event.button === 0 && edit.pointer === undefined) {
      event.currentTarget.setPointerCapture(pointer);
      edit.pointer = pointer;
      paint(point, true);
    } else if (edit.pointer === pointer) paint(point, false);
  }

  function end(event: PointerEvent<HTMLCanvasElement>) {
    const edit = brush.current;
    if (edit && edit.pointer === (event.pointerId ?? 0)) edit.pointer = undefined;
  }

  function key(event: KeyboardEvent<HTMLCanvasElement>) {
    if (disabled || !brush.current || brush.current.pointer !== undefined) return;
    const step = event.shiftKey ? 10 : 1;
    const { x, y } = position;
    if (event.key === "ArrowLeft") setPosition({ x: Math.max(0, x - step), y });
    else if (event.key === "ArrowRight") setPosition({ x: Math.min(width - 1, x + step), y });
    else if (event.key === "ArrowUp") setPosition({ x, y: Math.max(0, y - step) });
    else if (event.key === "ArrowDown") setPosition({ x, y: Math.min(height - 1, y + step) });
    else if (event.key === " " || event.key === "Enter") paint(position, true);
    else if ((event.ctrlKey || event.metaKey) && event.key === "z") undo();
    else return;
    followKey.current = true;
    setShow(true);
    event.preventDefault();
  }

  return <>
    {alpha && <div className="tool-row">
      <button className={restore ? "wwk-btn" : "wwk-btn primary"} aria-pressed={!restore}
        disabled={disabled} onClick={() => setRestore(false)}>Erase</button>
      <button className={restore ? "wwk-btn primary" : "wwk-btn"} aria-pressed={restore}
        disabled={disabled} onClick={() => setRestore(true)}>Restore</button>
      <label className="tool-row">Brush size
        <input type="range" min="1" max="256" disabled={disabled} value={size}
          onChange={e => setSize(Number(e.target.value))} />
      </label>
      <span className="tool-note">{size} px</span>
      <button className="wwk-btn" disabled={!undoable || disabled} onClick={undo}>Undo</button>
      <label className="tool-row">Background
        <select className="wwk-input" value={background} onChange={e => setBackground(e.target.value as keyof typeof backgrounds)}>
          <option value="checker">Checkerboard</option><option value="light">Light</option><option value="dark">Dark</option>
        </select>
      </label>
      <label className="tool-row">Zoom
        <select className="wwk-input" value={zoom} onChange={e => setZoom(Number(e.target.value))}>
          {[100, 200, 400, 800, 1600].map(value => <option key={value} value={value}>{value === 100 ? "Fit" : value + "%"}</option>)}
        </select>
      </label>
    </div>}
    <div style={{ overflow: "auto", maxHeight: "46vh", background: "var(--bg)", borderRadius: "var(--radius-md)" }}>
      <div style={{ position: "relative", marginInline: "auto", overflow: "hidden", background: backgrounds[background],
        width: `min(${zoom}%, ${44 * width / height * zoom / 100}vh)` }}>
        <canvas ref={canvas} width={width} height={height} tabIndex={alpha && !disabled ? 0 : -1}
          aria-label={alpha ? "Cutout preview" : "Photo preview"}
          style={{ display: "block", width: "100%", touchAction: "none", cursor: alpha ? "crosshair" : "default", outlineOffset: -2 }}
          onKeyDown={key} onFocus={() => setShow(true)} onBlur={() => setShow(false)}
          onPointerDown={e => move(e, true)} onPointerMove={e => move(e, false)}
          onPointerLeave={() => setShow(false)} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} />
        {alpha && show && <div ref={cursor} aria-hidden="true" style={{
          position: "absolute", pointerEvents: "none", borderRadius: "50%", border: "1px solid white", boxShadow: "0 0 0 1px black",
          left: (position.x + 0.5) * 100 / width + "%", top: (position.y + 0.5) * 100 / height + "%",
          width: size * 100 / width + "%", aspectRatio: "1", transform: "translate(-50%, -50%)",
        }} />}
      </div>
    </div>
    {alpha && <p className="tool-note">Drag to paint, or focus the preview. Move with arrows, hold Shift for 10 px and press Space to paint.</p>}
  </>;
}
