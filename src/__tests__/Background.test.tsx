import { queueSources } from "./queueFixture";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Background } from "../components/Background";
import { invoke } from "../invoke";
import { SessionProvider, ToolProvider } from "../workspace/SessionProvider";
import { InputProvider } from "../workspace/InputProvider";
import { InputChooserProvider } from "../workspace/InputChooser";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
const { listen } = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
const calls = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const values = [0, 12, 34, 47, 53, 88, 101, 125];
const matte = { width: 4, height: 2, hash: btoa("\0".repeat(32)), alpha: btoa(String.fromCharCode(...values)) };
const predict = vi.fn();
let selected: string | null;
let output: string | null;
let exported: number[];

beforeEach(() => {
  vi.resetAllMocks();
  selected = "photo.tiff";
  output = "result.png";
  listen.mockResolvedValue(vi.fn());
  predict.mockResolvedValue(matte);
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("ImageData", class {
    constructor(data: Uint8ClampedArray, width: number, height: number) { Object.assign(this, { data, width, height }); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ putImageData: vi.fn() } as unknown as CanvasRenderingContext2D);
  calls.mockImplementation(async (cmd, args) => {
    if (cmd === "queue_sources") return queueSources(args);
    if (cmd === "queue_begin" || cmd === "queue_end") return;
    if (cmd === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (cmd === "pick_file") return selected;
    if (cmd === "preview_cutout") {
      if (args?.path === "broken.png") throw Error("Invalid photo");
      const bytes = new Uint8Array(72);
      bytes.set([4, 0, 0, 0, 2], 32);
      [0, 145, 255, 255, 255, 255, 255, 255].forEach((a, i) => bytes[4*i+3] = a);
      return bytes.buffer;
    }
    if (cmd === "segment_image") return predict();
    if (cmd === "save_file_dialog") return output;
    if (cmd === "export_cutout") {
      exported = Array.from(atob((args?.mask as typeof matte).alpha), c => c.charCodeAt(0));
      return "result (2)." + output?.split(".").pop();
    }
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function open() {
  render(<SessionProvider><InputProvider><InputChooserProvider>
    <ToolProvider id="background" active><Background /></ToolProvider>
  </InputChooserProvider></InputProvider></SessionProvider>);
  click("Open photo");
  await screen.findByText("photo.tiff");
}

async function editor() {
  await open();
  click("Run");
  await screen.findByRole("button", { name: "Undo" });
  fireEvent.change(screen.getByLabelText("Brush size"), { target: { value: "1" } });
  const canvas = screen.getByLabelText("Cutout preview");
  canvas.setPointerCapture = vi.fn();
  canvas.getBoundingClientRect = () => new DOMRect(-100, 30, 400, 200);
  return canvas;
}

describe("Background · Background Remover", () => {
  it("waits for Run, explains a missing model and cancels only the active job", async () => {
    await open();
    expect(predict).not.toHaveBeenCalled();
    predict.mockRejectedValueOnce(Error("Install in Optional models"));
    click("Run");
    expect(await screen.findByRole("alert")).toHaveTextContent("Optional models");
    let finish!: (mask: typeof matte) => void;
    predict.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    click("Run");
    await waitFor(() => expect(predict).toHaveBeenCalledTimes(2));
    act(() => listen.mock.calls.at(-1)![1]({ payload: 0.54 }));
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", "0.54");
    const job = calls.mock.calls.at(-1)![1]?.job;
    click("Cancel");
    expect(calls).toHaveBeenCalledWith("cancel_job", { job });
    await act(async () => finish(matte));
    expect(button("Run")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("maps a zoomed drag to original pixels, restores source alpha and undoes exact feather values", async () => {
    const canvas = await editor();
    fireEvent.change(screen.getByLabelText("Zoom"), { target: { value: "200" } });
    for (const value of ["light", "dark", "checker"]) {
      fireEvent.change(screen.getByLabelText("Background"), { target: { value } });
      expect(screen.getByLabelText("Background")).toHaveValue(value);
    }
    fireEvent.pointerDown(canvas, { clientX: 50, clientY: 80 });
    fireEvent.pointerMove(canvas, { clientX: 250, clientY: 80 });
    fireEvent.pointerUp(canvas);
    click("Export");
    await screen.findByText(/result \(2\).png/);
    expect(exported).toEqual([0, 0, 0, 0, 53, 88, 101, 125]);
    click("Restore");
    fireEvent.pointerDown(canvas, { clientX: 50, clientY: 80 });
    fireEvent.pointerUp(canvas);
    expect(screen.queryByText("Send to")).toBeNull();
    click("Export");
    await screen.findByText("Send to");
    expect(exported[1]).toBe(145);
    click("Undo");
    click("Undo");
    output = "result.webp";
    fireEvent.change(screen.getByLabelText("Format"), { target: { value: "webp" } });
    click("Export");
    await screen.findByText(/result \(2\).webp/);
    expect(exported).toEqual(values);
  });

  it("scrolls the zoomed keyboard cursor into view at its new position without following pointer movement", async () => {
    const canvas = await editor();
    fireEvent.change(screen.getByLabelText("Zoom"), { target: { value: "800" } });
    fireEvent.focus(canvas);
    const positions: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
      positions.push(this.style.left);
    });
    fireEvent.keyDown(canvas, { key: "ArrowLeft" });
    fireEvent.keyDown(canvas, { key: "ArrowRight", shiftKey: true });
    fireEvent.pointerMove(canvas, { clientX: 50, clientY: 80 });
    expect(positions).toEqual(["37.5%", "87.5%"]);
  });

  it("protects keyboard edits, preserves work on canceled pickers and clears stale output on failed replacement", async () => {
    const canvas = await editor();
    fireEvent.keyDown(canvas, { key: "ArrowLeft" });
    fireEvent.keyDown(canvas, { key: " " });
    click("Open photo");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    click("Export");
    await screen.findByText("Send to");
    expect(exported[5]).toBe(0);
    selected = null;
    click("Open photo");
    await waitFor(() => expect(calls.mock.calls.filter(([c]) => c === "pick_file")).toHaveLength(3));
    expect(button("Send to")).toBeVisible();
    selected = "broken.png";
    click("Open photo");
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid photo");
    expect(screen.queryByText("Send to")).toBeNull();
    expect(screen.getByText("photo.tiff")).toBeVisible();
    expect(button("Undo")).toBeEnabled();
  });

  it("refuses to apply a matte after an on-disk replacement and lets the user retry", async () => {
    await open();
    predict.mockResolvedValueOnce({ ...matte, hash: "changed" });
    click("Run");
    expect(await screen.findByRole("alert")).toHaveTextContent("photo changed");
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    click("Run");
    expect(await screen.findByRole("button", { name: "Export" })).toBeEnabled();
  });

  it("bounds undo history and keeps an existing output after canceling the export picker", async () => {
    const canvas = await editor();
    for (let i = 0; i < 25; i++) {
      click(i % 2 ? "Restore" : "Erase");
      fireEvent.keyDown(canvas, { key: " " });
    }
    for (let i = 0; i < 24; i++) fireEvent.keyDown(canvas, { key: "z", ctrlKey: true });
    expect(button("Undo")).toBeDisabled();
    click("Export");
    await screen.findByText("Send to");
    expect(exported[6]).toBe(0);
    output = null;
    click("Export");
    await waitFor(() => expect(button("Export")).toBeEnabled());
    expect(button("Send to")).toBeVisible();
    expect(calls.mock.calls.filter(([cmd]) => cmd === "export_cutout")).toHaveLength(1);
  });
});
