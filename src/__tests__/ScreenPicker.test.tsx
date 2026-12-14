import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../App";
import { sample, ScreenPicker } from "../components/ScreenPicker";
import { invoke } from "../invoke";
import { ColorTransfer, createColorTransfer } from "../workspace/colorTransfer";
import { InputProvider } from "../workspace/InputProvider";
import { SessionProvider, ToolProvider } from "../workspace/SessionProvider";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const preview = "data:image/png;base64,AQID";
const redPixel = { width: 1, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255]) };

function files(paths: (string | null)[] = ["screen.png"]) {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "pick_file") return paths.shift();
    if (command === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (command === "inspect_art") {
      if (args?.path === "bad.png") throw Error("Invalid PNG");
      return { width: 2048, height: 32, preview };
    }
    if (command === "sample_pixel") return args?.x === 1025 ? [255, 0, 0] : [0, 0, 0];
    if (command === "capture_display") throw Error("Permission denied");
  });
}

function picker() {
  render(<SessionProvider><InputProvider><ToolProvider id="picker" active><ScreenPicker /></ToolProvider></InputProvider></SessionProvider>);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("ScreenPicker · Screen Color Picker", () => {
  it("reads the exact pixel and rejects coordinates outside the image", () => {
    expect(sample(redPixel, 0, 0)).toBe("#FF0000");
    expect(() => sample(redPixel, 1, 0)).toThrow();
  });

  it("waits for an explicit capture and maps negative origins and mixed DPI in physical pixels", async () => {
    const context = { drawImage: vi.fn(), getImageData: () => redPixel };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.mocked(invoke).mockResolvedValue({ monitors: [
      { x: 0, y: 0, width: 1920, height: 1080, scale: 1, png: preview },
      { x: -2560, y: -200, width: 2560, height: 1440, scale: 1.5, png: preview },
    ] });
    picker();
    expect(invoke).not.toHaveBeenCalled();
    click("Capture desktop");
    const display = await screen.findByLabelText("Display");
    fireEvent.change(display, { target: { value: "1" } });
    const image = screen.getByAltText("Sampling preview");
    fireEvent.load(image);
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 640, 360));
    fireEvent.click(image, { clientX: 170, clientY: 65 });
    expect(await screen.findByText("X -1920 · Y -20")).toBeVisible();
    fireEvent.keyDown(button("Sample pixel"), { key: "ArrowLeft" });
    expect(screen.getByText("X -1921 · Y -20")).toBeVisible();
    expect(context.drawImage).toHaveBeenLastCalledWith(image, 639, 180, 1, 1, 0, 0, 1, 1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByAltText("Sampling preview")).toBeNull();
    expect(screen.queryByText("#FF0000")).toBeNull();
  });

  it("ignores an acquisition that resolves after Escape", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(invoke).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    picker();
    click("Capture desktop");
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => finish({ monitors: [{ x: 0, y: 0, width: 1, height: 1, scale: 1, png: preview }] }));
    expect(screen.queryByAltText("Sampling preview")).toBeNull();
    expect(button("Capture desktop")).toBeEnabled();
  });

  it("offers screenshots after denial, samples beyond the bounded preview and copies each format", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    files(["screen.png", null, "bad.png"]);
    picker();
    click("Capture desktop");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Permission denied.*screenshot/i);
    click("Open screenshot");
    await screen.findByText("#000000");
    fireEvent.keyDown(button("Sample pixel"), { key: "ArrowRight" });
    await screen.findByText("#FF0000");
    expect(invoke).toHaveBeenCalledWith("sample_pixel", { path: "screen.png", x: 1025, y: 16 });
    for (const name of ["HEX", "RGB", "HSL"]) await act(async () => click("Copy " + name));
    expect(writeText.mock.calls).toEqual([["#FF0000"], ["rgb(255, 0, 0)"], ["hsl(0, 100%, 50%)"]]);
    await act(async () => click("Open screenshot"));
    expect(button("Copy HEX")).toBeEnabled();
    click("Open screenshot");
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid PNG");
    expect(screen.getByAltText("Sampling preview")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copy HEX" })).toBeNull();
  });

  it("does not resurrect a sample after cancel", async () => {
    files();
    picker();
    click("Open screenshot");
    await screen.findByText("#000000");
    let finish!: (value: number[]) => void;
    vi.mocked(invoke).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    fireEvent.keyDown(button("Sample pixel"), { key: "ArrowRight" });
    await waitFor(() => expect(finish).toBeDefined());
    click("Cancel");
    await act(async () => finish([255, 0, 0]));
    expect(screen.queryByText("#FF0000")).toBeNull();
    expect(screen.queryByAltText("Sampling preview")).toBeNull();
  });

  it("cancels a sent color before the lazy Contrast pane registers", async () => {
    files();
    const channel = createColorTransfer();
    const delivery = vi.spyOn(channel, "deliver");
    render(<SessionProvider><InputProvider><ColorTransfer.Provider value={channel}>
      <ToolProvider id="picker" active><ScreenPicker /></ToolProvider>
    </ColorTransfer.Provider></InputProvider></SessionProvider>);
    click("Open screenshot");
    await screen.findByText("#000000");
    await act(async () => click("Send to Contrast Checker"));
    expect(delivery).toHaveBeenCalledOnce();
    expect(button("Capture desktop")).toBeDisabled();
    await act(async () => click("Cancel"));
    const receive = vi.fn();
    await act(async () => { channel.register(receive); });
    expect(receive).not.toHaveBeenCalled();
    expect(await delivery.mock.results[0].value).toBe(false);
    expect(button("Capture desktop")).toBeEnabled();
  });

  it("drops stale or failed lazy handoffs before a receiver mounts", async () => {
    const channel = createColorTransfer();
    const receive = vi.fn();
    const stale = channel.deliver("#001122");
    const fresh = channel.deliver("#334455");
    const detach = channel.register(receive);
    expect(receive.mock.calls).toEqual([["#334455"]]);
    expect(await stale).toBe(false);
    expect(await fresh).toBe(true);
    detach();
    const pending = channel.deliver("#556677");
    const recover = channel.failed();
    expect(await pending).toBe(false);
    expect(await channel.deliver("#778899")).toBe(false);
    recover();
    channel.register(receive);
    expect(receive).toHaveBeenCalledTimes(1);
  });

  it("guards foreground edits and never replays a declined or consumed transfer", async () => {
    files();
    render(<App />);
    click("Design");
    click("Screen Color Picker");
    await screen.findByRole("heading", { name: "Screen Color Picker" });
    click("Open screenshot");
    await screen.findByText("#000000");
    click("Send to Contrast Checker");
    await waitFor(() => expect(screen.getByLabelText("Text HEX")).toHaveValue("#000000"));
    fireEvent.change(screen.getByLabelText("Text HEX"), { target: { value: "#123" } });
    fireEvent.change(screen.getByLabelText("Background HEX"), { target: { value: "#abc" } });
    const tab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));
    tab("Screen Color Picker");
    click("Send to Contrast Checker");
    await screen.findByRole("alertdialog");
    await act(async () => click("Keep editing"));
    tab("Contrast Checker");
    expect(screen.getByLabelText("Text HEX")).toHaveValue("#123");
    tab("Screen Color Picker");
    fireEvent.keyDown(button("Sample pixel"), { key: "ArrowRight" });
    await screen.findByText("#FF0000");
    click("Send to Contrast Checker");
    await screen.findByRole("alertdialog");
    click("Discard and replace");
    await waitFor(() => expect(screen.getByLabelText("Text HEX")).toHaveValue("#FF0000"));
    expect(screen.getByLabelText("Background HEX")).toHaveValue("#abc");
    click("Close Contrast Checker");
    click("Discard and close");
    await waitFor(() => expect(screen.queryByRole("tab", { name: "Contrast Checker" })).toBeNull());
    click("Design");
    click("Contrast Checker");
    expect(await screen.findByLabelText("Text HEX")).toHaveValue("#14213d");
  });
});
