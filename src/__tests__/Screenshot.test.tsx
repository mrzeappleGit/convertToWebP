/// <reference types="node" />
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCanvas, ImageData as Pixels } from "@napi-rs/canvas";
import { Blob } from "node:buffer";
import { decode } from "fast-png";
import { flattenImage, type Mark } from "../components/annotations";
import { Screenshot } from "../components/Screenshot";
import { invoke } from "../invoke";
import { SessionProvider, ToolProvider } from "../workspace/SessionProvider";
import { InputProvider } from "../workspace/InputProvider";
import { InputChooserProvider } from "../workspace/InputChooser";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
const calls = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const ready = () => waitFor(() => expect(button("Save PNG")).toBeEnabled());
let selected: string | null;
let captured: {width: number; height: number; png: string}[];
let output: string | null;
const fixture = createCanvas(32, 16);
fixture.getContext("2d").fillStyle = "#33aa77";
fixture.getContext("2d").fillRect(0, 0, 31, 16);

beforeEach(() => {
  vi.resetAllMocks();
  selected = "photo.tif";
  output = "image.png";
  captured = [];
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("Blob", Blob);
  vi.stubGlobal("ImageData", Pixels);
  vi.stubGlobal("OffscreenCanvas", function(width: number, height: number) { return createCanvas(width, height); });
  vi.stubGlobal("createImageBitmap", vi.fn(async () => Object.assign(fixture, { close: vi.fn() })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ putImageData: vi.fn() } as unknown as CanvasRenderingContext2D);
  calls.mockImplementation(async (cmd, args) => {
    if (cmd === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (cmd === "pick_file") return selected;
    if (cmd === "read_document") {
      if (args?.path === "broken.png") throw Error("Bad image");
      return new ArrayBuffer(10);
    }
    if (cmd === "prepare_comparison") return new ArrayBuffer(0);
    if (cmd === "save_file_dialog") return output;
    if (cmd === "publish_document") return "image (2).png";
    if (cmd === "capture_display") return { monitors: captured };
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function mount() {
  render(<SessionProvider><InputProvider><InputChooserProvider>
    <ToolProvider id="screenshot" active><Screenshot /></ToolProvider>
  </InputChooserProvider></InputProvider></SessionProvider>);
}

async function open() {
  mount();
  click("Open image");
  await screen.findByText("photo.tif");
  return screen.getByLabelText("Screenshot preview");
}

function drag(view: HTMLElement, x1: number, y1: number, x2: number, y2: number) {
  view.setPointerCapture = vi.fn();
  view.getBoundingClientRect = () => new DOMRect(-100, 20, 320, 160);
  fireEvent.pointerDown(view, { clientX: -100 + 10*x1, clientY: 20 + 10*y1 });
  fireEvent.pointerMove(view, { clientX: -100 + 10*x2, clientY: 20 + 10*y2 });
  fireEvent.pointerUp(view, { clientX: -100 + 10*x2, clientY: 20 + 10*y2 });
}

function png(command: string) {
  const bytes = calls.mock.calls.filter(([cmd]) => cmd === command).at(-1)![1] as unknown as Uint8Array;
  const { data, width, height } = decode(bytes);
  expect([width, height]).toEqual([32, 16]);
  return (x: number, y: number) => Array.from(data.slice((y*width+x)*4, (y*width+x+1)*4));
}

describe("Screenshot · Screenshot Editor", () => {
  it("uses kit colors and guards previously annotated labels if a font disappears", async () => {
    const canvas = await open();
    const face = { name: "Verdana", family: "Verdana", hash: btoa("a".repeat(32)), weight: 400, style: "italic" };
    const kit = { id: crypto.randomUUID(), version: 1,
      value: { name: "Studio", colors: ["#224466"], fonts: [face], logo: null } };
    let missing = false;
    calls.mockImplementation(async cmd => {
      if (cmd === "list_records") return [kit];
      if (cmd === "load_record") return kit;
      if (cmd === "brand_font") {
        if (missing) throw Error("Missing font Verdana");
        return face;
      }
    });
    click("Brand kit");
    fireEvent.click(await screen.findByRole("button", { name: "Studio" }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply kit" }));
    await waitFor(() => expect(screen.getByLabelText("Color")).toHaveValue("#224466"));
    click("Label");
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "A" } });
    fireEvent.keyDown(canvas, { key: "Enter" });
    await ready();
    click("Rectangle");
    drag(canvas, 5, 5, 10, 10);
    await ready();
    missing = true;
    click("Undo");
    await ready();
    expect(button("Redo")).toBeEnabled();
    click("Copy PNG");
    await screen.findByText(/Missing font Verdana/);
    expect(calls).not.toHaveBeenCalledWith("copy_png", expect.anything(), expect.anything());
    click("Undo");
    await ready();
    click("Copy PNG");
    await screen.findByText("PNG copied");
  });

  it("masks before blur and after all edits, preserving the original and stripping hidden alpha", () => {
    const source = fixture.getContext("2d").getImageData(0, 0, 32, 16) as unknown as ImageData;
    source.data.set([130, 73, 42, 0], 31*4);
    const marks: Mark[] = [
      { kind: "blur", from: { x: 0, y: 0 }, to: { x: 23, y: 15 } },
      { kind: "redact", from: { x: 12, y: 10 }, to: { x: 5, y: 4 } },
      { kind: "text", from: { x: 4, y: 1 }, text: "Test", font: "sans-serif", size: 10, color: "#ff0000" },
      { kind: "arrow", from: { x: 1, y: 7 }, to: { x: 21, y: 7 }, color: "#ff0000", size: 2 },
    ];
    const result = flattenImage(source, marks);
    expect(Array.from(result.data.slice(31*4, 32*4))).toEqual([0, 0, 0, 0]);
    const offset = (7*32+8)*4;
    expect(Array.from(result.data.slice(offset, offset+4))).toEqual([0, 0, 0, 255]);
    expect(Array.from(source.data.slice(offset, offset+4))).toEqual([51, 170, 119, 255]);
    source.data.set([255, 255, 255, 255], offset);
    expect(flattenImage(source, marks).data).toEqual(result.data);
    expect(result.data[(7*32+2)*4]).toBe(255);
    expect(result.data[(11*32+10)*4+1]).toBeLessThan(170);
  });

  it("copies and saves independently decodable PNGs with final opaque masks after zoomed edits", async () => {
    const canvas = await open();
    fireEvent.change(screen.getByLabelText("Zoom"), {target: {value: "200"}});
    click("Redact");
    drag(canvas, 10, 10, 3, 3);
    await ready();
    click("Rectangle");
    drag(canvas, 5, 5, 20, 12);
    await ready();
    click("Copy PNG");
    await screen.findByText("PNG copied");
    click("Save PNG");
    await screen.findByText(/image \(2\).png/);
    for (const command of ["copy_png", "publish_document"]) {
      const pixel = png(command);
      expect(pixel(5, 5)).toEqual([0, 0, 0, 255]);
      expect(pixel(16, 5)).not.toEqual([51, 170, 119, 255]);
      expect(pixel(0, 0)).toEqual([51, 170, 119, 255]);
      expect(pixel(31, 0)).toEqual([0, 0, 0, 0]);
    }
    click("Undo");
    await ready();
    expect(screen.queryByText("Send to")).toBeNull();
    click("Undo");
    await ready();
    click("Redo");
    await ready();
    click("Save PNG");
    await screen.findByText("Send to");
    expect(png("publish_document")(5, 5)).toEqual([0, 0, 0, 255]);
    expect(png("publish_document")(16, 5)).toEqual([51, 170, 119, 255]);
    click("Redo");
    await ready();
    expect(screen.queryByText("Send to")).toBeNull();
  });

  it("removes the unredacted Send to action immediately while redo waits on the worker", async () => {
    const canvas = await open();
    click("Redact");
    drag(canvas, 3, 3, 10, 10);
    await ready();
    click("Undo");
    await ready();
    click("Save PNG");
    await screen.findByText("Send to");
    expect(png("publish_document")(5, 5)).toEqual([51, 170, 119, 255]);

    let finish!: () => void;
    vi.stubGlobal("Worker", class {
      onmessage!: (event: { data: ImageData }) => void;
      postMessage({ source, marks }: { source: ImageData; marks: Mark[] }) {
        finish = () => this.onmessage({ data: flattenImage(source, marks) });
      }
      terminate = vi.fn();
    });
    click("Redo");
    expect(screen.queryByText("Send to")).toBeNull();
    expect(button("Save PNG")).toBeDisabled();
    await act(async () => finish());
    expect(screen.queryByText("Send to")).toBeNull();
    click("Save PNG");
    await screen.findByText("Send to");
    expect(png("publish_document")(5, 5)).toEqual([0, 0, 0, 255]);
  });

  it("keeps the prior file on canceled capture, canceled pickers and failed replacement", async () => {
    await open();
    click("Save PNG");
    await screen.findByText("Send to");
    selected = output = null;
    click("Open image");
    await waitFor(() => expect(calls.mock.calls.filter(([cmd]) => cmd === "pick_file")).toHaveLength(2));
    click("Save PNG");
    await waitFor(() => expect(button("Save PNG")).toBeEnabled());
    click("Capture region");
    await waitFor(() => expect(button("Capture region")).toBeEnabled());
    captured = [{ width: 32, height: 16, png: fixture.toDataURL() }];
    click("Capture region");
    await screen.findByText("Cancel capture");
    fireEvent.keyDown(window, {key: "Escape"});
    expect(screen.queryByText("Cancel capture")).toBeNull();
    expect(button("Send to")).toBeVisible();
    const view = screen.getByLabelText("Screenshot preview");
    selected = "broken.png";
    click("Open image");
    expect(await screen.findByRole("alert")).toHaveTextContent("Bad image");
    expect(screen.queryByText("Send to")).toBeNull();
    expect(screen.getByLabelText("Screenshot preview")).toBe(view);
  });

  it("discards both monitor previews and exports only the selected physical pixels", async () => {
    mount();
    captured = [
      {width: 16, height: 16, png: createCanvas(16, 16).toDataURL()},
      {width: 32, height: 16, png: fixture.toDataURL()},
    ];
    click("Capture region");
    const first = (await screen.findByLabelText("Capture preview")).querySelector("img")!;
    expect(first.src).toBe(captured[0].png);
    fireEvent.change(screen.getByLabelText("Display"), { target: { value: "1" } });
    expect(first).not.toHaveAttribute("src");
    const view = screen.getByLabelText("Capture preview");
    const second = view.querySelector("img")!;
    expect(second.src).toBe(captured[1].png);
    Object.defineProperty(second, "naturalWidth", { value: 32 });
    // jsdom cannot decode img tags. Supply the exact synthetic monitor
    // behind the tag while letting the canvas do the actual pixel crop.
    vi.stubGlobal("OffscreenCanvas", function(width: number, height: number) {
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext("2d");
      const draw = ctx.drawImage.bind(ctx);
      ctx.drawImage = (image, ...args: number[]) => {
        expect(image).toBe(second);
        Reflect.apply(draw, ctx, [fixture, ...args]);
      };
      return canvas;
    });
    drag(view, 31, 10, 28, 9);
    expect(second).not.toHaveAttribute("src");
    expect(screen.getByText("Captured region")).toBeVisible();
    click("Save PNG");
    await screen.findByText("Send to");
    const png = calls.mock.calls.find(([cmd]) => cmd === "publish_document")![1] as unknown as Uint8Array;
    const { width, height, data } = decode(png);
    expect([width, height]).toEqual([4, 2]);
    expect(Array.from(data.slice(8, 16))).toEqual([51, 170, 119, 255, 0, 0, 0, 0]);
    expect(calls.mock.calls.map(([cmd]) => cmd)).not.toContain("inspect_input");
  });

  it("accepts image paste, protects unsaved revisions and supports keyboard marks", async () => {
    mount();
    fireEvent.paste(window, {clipboardData: {files: [new Blob([new Uint8Array(5)], {type: "image/png"})]}});
    const view = await screen.findByLabelText("Screenshot preview");
    click("Redact");
    for (const key of ["Enter", "ArrowRight", "ArrowDown", "Enter"]) fireEvent.keyDown(view, {key});
    await ready();
    expect(button("Undo")).toBeEnabled();
    click("Open image");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    expect(button("Undo")).toBeEnabled();
    click("Capture region");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    expect(calls).not.toHaveBeenCalledWith("capture_display");
  });
});
