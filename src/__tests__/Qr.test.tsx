import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { decode } from "fast-png";
import jsQR from "jsqr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Qr } from "../components/Qr";
import { handleQrRequest, type QrRequest, type QrResponse } from "../components/qrImage";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../invoke", () => ({ invoke }));

const payload = "  https://example.invalid/雪?emoji=🧶  ";
const edit = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = (format: string) => screen.getByRole("button", { name: "Save " + format });
const preview = () => screen.findByRole("img", { name: "QR code preview" });

class TestWorker {
  static automatic = true;
  static jobs: Array<{ worker: TestWorker; request: QrRequest }> = [];
  onmessage?: (event: { data: QrResponse }) => void;
  onerror?: () => void;
  terminate = vi.fn();

  postMessage(request: QrRequest) {
    TestWorker.jobs.push({ worker: this, request });
    if (TestWorker.automatic) queueMicrotask(() => this.reply(request));
  }

  reply(request: QrRequest) {
    try {
      this.onmessage?.({ data: handleQrRequest(request) });
    } catch (error) {
      this.onmessage?.({ data: { error: (error as Error).message } });
    }
  }
}

beforeEach(() => {
  vi.stubGlobal("Worker", TestWorker);
  TestWorker.jobs = [];
  TestWorker.automatic = true;
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args) => {
    if (command === "save_file_dialog") return args.defaultName;
    if (command === "save_text") return "qr-code-2.svg";
    if (command === "save_raster") return "qr-code-2.png";
    throw Error("Unexpected command " + command);
  });
});

async function applyPreset(options: Record<string, string>) {
  invoke.mockResolvedValueOnce([{ id: "test", version: 1, value: { name: "Preset", tool: "qr", options } }]);
  fireEvent.click(screen.getByText("Custom Presets"));
  const apply = await screen.findByText("Apply");
  invoke.mockClear();
  await act(async () => { fireEvent.click(apply); });
  expect(invoke).not.toHaveBeenCalled();
}

describe("QR Code Generator", () => {
  it("reuses the existing matrix for display-only presets", async () => {
    render(<Qr />);
    edit("Text or URL", payload);
    const path = (await preview()).querySelector("path")!.getAttribute("d");
    await applyPreset({ foreground: "#113355", size: "640" });
    expect(TestWorker.jobs).toHaveLength(1);
    expect((await preview()).querySelector("path")).toHaveAttribute("d", path);
    expect((await preview()).querySelector("path")).toHaveAttribute("fill", "#113355");
    expect(screen.getByLabelText("Export size (px)")).toHaveValue(640);
    expect(save("PNG")).toBeEnabled();
  });

  it("waits for explicit refresh after a correction preset and keeps direct edits live", async () => {
    render(<Qr />);
    edit("Text or URL", payload);
    await preview();
    await applyPreset({ correction: "H" });
    expect(TestWorker.jobs).toHaveLength(1);
    expect(screen.queryByRole("img", { name: "QR code preview" })).toBeNull();
    expect(save("PNG")).toBeDisabled();
    expect(save("SVG")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh preview" }));
    await preview();
    expect(TestWorker.jobs[1].request).toEqual({ kind: "matrix", text: payload, correction: "H" });
    expect(save("PNG")).toBeEnabled();
    await applyPreset({ correction: "Q" });
    expect(TestWorker.jobs).toHaveLength(2);
    edit("Text or URL", "edited");
    await preview();
    expect(TestWorker.jobs[2].request).toEqual({ kind: "matrix", text: "edited", correction: "Q" });
    edit("Error correction", "M");
    await preview();
    expect(TestWorker.jobs[3].request).toEqual({ kind: "matrix", text: "edited", correction: "M" });
  });

  it("exports a square, integer-scaled PNG with a quiet zone and lossless UTF-8", async () => {
    render(<Qr />);
    edit("Text or URL", payload);
    edit("Export size (px)", "321");
    await preview();
    fireEvent.click(save("PNG"));
    await screen.findByText("Saved: qr-code-2.png");
    const { data } = invoke.mock.calls.find(([command]) => command === "save_raster")![1];
    const png = decode(Uint8Array.from(atob(data.split(",")[1]), char => char.charCodeAt(0)));
    expect(png.width).toBe(png.height);
    expect(png.width).toBeLessThanOrEqual(321);
    const rgba = new Uint8ClampedArray(png.width * png.height * 4);
    let margin = png.width;
    for (let y = 0; y < png.height; y++) {
      for (let x = 0; x < png.width; x++) {
        const index = y * png.width + x;
        rgba.set(png.data.subarray(index * 3, index * 3 + 3), index * 4);
        rgba[index * 4 + 3] = 255;
        if (rgba[index * 4] === 0) margin = Math.min(margin, x, y, png.width - 1 - x, png.height - 1 - y);
      }
    }
    const scale = margin / 4;
    expect(Number.isInteger(scale)).toBe(true);
    expect(png.width % scale).toBe(0);
    expect(margin).toBeGreaterThan(0);
    expect(jsQR(rgba, png.width, png.height)?.data).toBe(payload);
  });

  it("exports SVG with the same geometry as the preview and a four-module border", async () => {
    render(<Qr />);
    edit("Text or URL", payload);
    await preview();
    fireEvent.click(save("SVG"));
    await screen.findByText("Saved: qr-code-2.svg");
    const { content } = invoke.mock.calls.find(([command]) => command === "save_text")![1];
    const svg = new DOMParser().parseFromString(content, "image/svg+xml").documentElement;
    const previewSvg = screen.getByRole("img", { name: "QR code preview" });
    const [x, y, side, height] = svg.getAttribute("viewBox")!.split(" ").map(Number);
    expect(x).toBe(0);
    expect(y).toBe(0);
    expect(side).toBe(height);
    expect(svg.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(svg.getAttribute("width")).toBe(svg.getAttribute("height"));
    expect(Number(svg.getAttribute("width")) % side).toBe(0);
    const path = svg.querySelector("path")!.getAttribute("d");
    expect(path).toBe(previewSvg.querySelector("path")!.getAttribute("d"));

    const scale = 4;
    const width = side * scale;
    const rgba = new Uint8ClampedArray(width * width * 4).fill(255);
    const runs = [...path!.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)];
    expect(runs.length).toBeGreaterThan(0);
    for (const [, left, top, length] of runs) {
      expect(Number(left)).toBeGreaterThanOrEqual(4);
      expect(Number(top)).toBeGreaterThanOrEqual(4);
      expect(Number(left) + Number(length)).toBeLessThanOrEqual(side - 4);
      expect(Number(top)).toBeLessThan(side - 4);
      for (let row = Number(top) * scale; row < (Number(top) + 1) * scale; row++) {
        for (let col = Number(left) * scale; col < (Number(left) + Number(length)) * scale; col++) {
          rgba.fill(0, (row * width + col) * 4, (row * width + col) * 4 + 3);
        }
      }
    }

    expect(jsQR(rgba, width, width)?.data).toBe(payload);
  });

  it("warns on low contrast and blocks invalid settings, blank text and excess UTF-8 data", async () => {
    render(<Qr />);
    expect(save("PNG")).toBeDisabled();
    edit("Text or URL", "  ");
    expect(save("SVG")).toBeDisabled();
    edit("Text or URL", "Scan this");
    await preview();
    edit("Foreground", "#eeeeee");
    expect(screen.getByText(/low contrast/i)).toBeVisible();
    expect(save("SVG")).toBeEnabled();
    edit("Margin (modules)", "3");
    expect(save("SVG")).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/at least 4/i);
    edit("Margin (modules)", "4");
    edit("Export size (px)", "20");
    expect(save("PNG")).toBeDisabled();
    edit("Export size (px)", "512");
    edit("Text or URL", "界".repeat(1000));
    expect(await screen.findByRole("alert")).toHaveTextContent(/too long/i);
    expect(save("SVG")).toBeDisabled();
    expect(screen.queryByRole("img", { name: "QR code preview" })).toBeNull();
  });

  it("leaves the last successful export on cancellation and clears it on edit or failure", async () => {
    render(<Qr />);
    edit("Text or URL", "first");
    await preview();
    fireEvent.click(save("SVG"));
    await screen.findByText("Saved: qr-code-2.svg");
    invoke.mockResolvedValueOnce(null);
    fireEvent.click(save("PNG"));
    await waitFor(() => expect(save("PNG")).toBeEnabled());
    expect(screen.getByText("Saved: qr-code-2.svg")).toBeVisible();
    invoke.mockResolvedValueOnce("qr-code.svg").mockRejectedValueOnce("Disk full");
    fireEvent.click(save("SVG"));
    await screen.findByText("Disk full");
    expect(screen.queryByText("Saved: qr-code-2.svg")).toBeNull();
    edit("Text or URL", "second");
    expect(screen.queryByText("Disk full")).toBeNull();
  });

  it("ignores an export response when a newer draft replaces it", async () => {
    let finish!: (path: string) => void;
    const pending = new Promise<string>(resolve => { finish = resolve; });
    invoke.mockResolvedValueOnce("qr-code.svg").mockReturnValueOnce(pending);
    render(<Qr />);
    edit("Text or URL", "old");
    await preview();
    fireEvent.click(save("SVG"));
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    edit("Text or URL", "new");
    finish("qr-code.svg");
    await waitFor(() => expect(save("SVG")).toBeEnabled());
    expect(screen.queryByText("Saved: qr-code.svg")).toBeNull();
  });

  it("gates exports on worker results, retries a failed preview and ignores a stale worker response", async () => {
    TestWorker.automatic = false;
    render(<Qr />);
    edit("Text or URL", "old preview");
    const old = TestWorker.jobs[0];
    expect(save("SVG")).toBeDisabled();
    edit("Text or URL", "new preview");
    expect(old.worker.terminate).toHaveBeenCalled();
    const latest = TestWorker.jobs[1];
    await act(() => latest.worker.onerror?.());
    expect(screen.getByRole("alert")).toHaveTextContent("Could not generate the QR preview.");

    fireEvent.click(screen.getByRole("button", { name: "Retry preview" }));
    const retry = TestWorker.jobs[2];
    expect(retry.request).toEqual({ kind: "matrix", text: "new preview", correction: "M" });
    await act(() => retry.worker.reply(retry.request));
    const latestPath = (await preview()).querySelector("path")!.getAttribute("d");
    await act(() => old.worker.reply(old.request));
    expect((await preview()).querySelector("path")!.getAttribute("d")).toBe(latestPath);
    expect(save("SVG")).toBeEnabled();
  });

  it("does not write a PNG when an edit supersedes its encoding worker", async () => {
    render(<Qr />);
    edit("Text or URL", "old QR");
    await preview();
    TestWorker.automatic = false;
    fireEvent.click(save("PNG"));
    await waitFor(() => expect(TestWorker.jobs).toHaveLength(2));
    const png = TestWorker.jobs[1];
    expect(png.request.kind).toBe("png");
    edit("Foreground", "#222222");
    await act(() => png.worker.reply(png.request));
    expect(save("PNG")).toBeEnabled();
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(["save_file_dialog"]);
  });
});
