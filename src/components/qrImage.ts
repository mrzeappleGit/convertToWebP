import { encode } from "fast-png";
import qrcode from "qrcode-generator";
import { channels } from "./colors";

export type Correction = "L" | "M" | "Q" | "H";
type Run = { x: number; y: number; length: number };
export type Matrix = { modules: number; runs: Run[] };
type PngSettings = {
  runs: Run[];
  pixels: number;
  scale: number;
  margin: number;
  foreground: string;
  background: string;
};

export type QrRequest =
  | { kind: "matrix"; text: string; correction: Correction }
  | { kind: "png"; settings: PngSettings };
export type QrResponse = { matrix: Matrix } | { data: string } | { error: string };

const utf8 = new TextEncoder();
const maxPayloadBytes = 2953;

qrcode.stringToBytes = text => Array.from(utf8.encode(text));

function makeMatrix(text: string, correction: Correction) {
  const capacity = "Text is too long for this error correction level. Shorten it or choose a lower level.";
  if (text.length > maxPayloadBytes || utf8.encode(text).length > maxPayloadBytes) throw Error(capacity);

  const matrix = qrcode(0, correction);
  matrix.addData(text, "Byte");
  try {
    matrix.make();
    return matrix;
  } catch (error) {
    const message = String(error).startsWith("code length overflow") ? capacity : "Could not generate the QR code.";
    throw Error(message, { cause: error });
  }
}

function darkRuns(matrix: ReturnType<typeof makeMatrix>) {
  const modules = matrix.getModuleCount();
  const runs: Run[] = [];
  for (let row = 0; row < modules; row++) {
    let start = 0;
    while (start < modules) {
      if (!matrix.isDark(row, start)) {
        start++;
        continue;
      }
      let end = start + 1;
      while (end < modules && matrix.isDark(row, end)) end++;
      runs.push({ x: start, y: row, length: end - start });
      start = end;
    }
  }
  return runs;
}

function pngData(runs: Run[], pixels: number, scale: number, margin: number, foreground: string, background: string) {
  const dark = channels(foreground);
  const light = channels(background);
  const stride = pixels * 3;
  const data = new Uint8Array(pixels * stride);
  for (let x = 0; x < stride; x += 3) data.set(light, x);
  for (let y = 1; y < pixels; y++) data.copyWithin(y * stride, 0, stride);
  for (const run of runs) {
    const startX = (run.x + margin) * scale * 3;
    const endX = startX + run.length * scale * 3;
    for (let row = (run.y + margin) * scale; row < (run.y + margin + 1) * scale; row++) {
      const rowStart = row * stride;
      for (let offset = rowStart + startX; offset < rowStart + endX; offset += 3) data.set(dark, offset);
    }
  }
  const png = encode({ width: pixels, height: pixels, channels: 3, depth: 8, data });
  let binary = "";
  for (const byte of png) binary += String.fromCharCode(byte);
  return "data:image/png;base64," + btoa(binary);
}

export function handleQrRequest(request: QrRequest): Exclude<QrResponse, { error: string }> {
  if (request.kind === "matrix") {
    const matrix = makeMatrix(request.text, request.correction);
    return { matrix: { modules: matrix.getModuleCount(), runs: darkRuns(matrix) } };
  }
  const { runs, pixels, scale, margin, foreground, background } = request.settings;
  return { data: pngData(runs, pixels, scale, margin, foreground, background) };
}
