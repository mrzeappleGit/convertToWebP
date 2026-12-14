export type Point = { x: number; y: number };
type Span = { from: Point; to: Point };
type Ink = { size: number; color: string };
export type Mark =
  | (Span & Ink & { kind: "arrow" | "rectangle" })
  | (Ink & { kind: "text"; from: Point; font: string; text: string; weight?: number; style?: string })
  | (Span & { kind: "blur" })
  | (Span & { kind: "redact" });

// Both endpoints are selected pixels. Even a single click covers one pixel.
export function bounds(a: Point, b: Point) {
  const x = Math.floor(Math.min(a.x, b.x));
  const y = Math.floor(Math.min(a.y, b.y));
  return {
    x, y,
    width: Math.floor(Math.max(a.x, b.x)) - x + 1,
    height: Math.floor(Math.max(a.y, b.y)) - y + 1,
  };
}

export function surface(width: number, height: number) {
  if (width < 1 || height < 1 || Math.max(width, height) > 16384 || width * height > 32_000_000) {
    throw Error("Choose an area up to 16,384 px per side and 32 million pixels.");
  }
  const context = new OffscreenCanvas(width, height).getContext("2d");
  if (!context) throw Error("Could not create an image canvas.");
  return context;
}

export function flattenImage(source: ImageData, marks: Mark[]): ImageData {
  const context = surface(source.width, source.height);
  context.putImageData(source, 0, 0);

  function mask() {
    context.fillStyle = "#000";
    for (const mark of marks) {
      if (mark.kind !== "redact") continue;
      const { x, y, width, height } = bounds(mark.from, mark.to);
      context.fillRect(x, y, width, height);
    }
  }
  // Block sampling by overlapping blurs, including ones earlier in history.
  mask();
  for (const mark of marks) {
    const { from } = mark;
    if (mark.kind === "redact") continue;
    if (mark.kind === "text") {
      context.fillStyle = mark.color;
      context.font = `${mark.style ?? "normal"} ${mark.weight ?? "bold"} ${mark.size}px ${mark.font}`;
      context.textBaseline = "top";
      context.fillText(mark.text, from.x, from.y);
      continue;
    }
    const { to } = mark;
    const { x, y, width, height } = bounds(from, to);
    if (mark.kind === "blur") {
      context.save();
      context.beginPath();
      context.rect(x, y, width, height);
      context.clip();
      context.filter = "blur(6px)";
      context.drawImage(context.canvas, 0, 0);
      context.restore();
      continue;
    }
    context.strokeStyle = mark.color;
    context.lineWidth = mark.size;
    if (mark.kind === "rectangle") {
      context.strokeRect(x, y, width, height);
    } else {
      const angle = Math.atan2(to.y - from.y, to.x - from.x);
      const length = Math.min(mark.size * 5, Math.hypot(to.x - from.x, to.y - from.y) * 0.6);
      context.beginPath();
      context.moveTo(from.x, from.y);
      context.lineTo(to.x, to.y);
      for (const delta of [-0.55, 0.55]) {
        context.moveTo(to.x, to.y);
        context.lineTo(to.x - length * Math.cos(angle + delta), to.y - length * Math.sin(angle + delta));
      }
      context.stroke();
    }
  }
  mask();
  const result = context.getImageData(0, 0, source.width, source.height);
  for (let i = 3; i < result.data.length; i += 4) {
    if (result.data[i] === 0) result.data.fill(0, i - 3, i);
  }
  return result;
}

// The panel uses this module as a worker for full-resolution composites.
// The same operation also works without React or an open tab.
if (typeof document === "undefined" && typeof self !== "undefined") {
  self.onmessage = ({ data }: MessageEvent<{ source: ImageData; marks: Mark[] }>) => {
    const result = flattenImage(data.source, data.marks);
    self.postMessage(result, { transfer: [result.data.buffer] });
  };
}
