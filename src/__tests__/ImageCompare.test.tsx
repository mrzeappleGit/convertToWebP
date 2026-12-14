import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageCompare } from "../components/ImageCompare";
import { layoutPair } from "../components/compareGeometry";
import { invoke } from "../invoke";
import { Inputs, type Loader } from "../workspace/inputs";
import { InputChooserProvider } from "../workspace/InputChooser";
import { InputProvider } from "../workspace/InputProvider";
import { SessionProvider } from "../workspace/SessionProvider";
import { SendTo } from "../workspace/SendTo";
import { ToolContext } from "../workspace/session";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const file = (path: string) => ({ path, kind: "file" as const, hasImages: false });
const revoke = vi.fn();
const decode = vi.fn<() => Promise<void>>();
let selected: string | null;
let urls: Blob[];

beforeEach(() => {
  vi.resetAllMocks();
  selected = "source.tiff";
  urls = [];
  decode.mockResolvedValue(undefined);
  vi.stubGlobal("URL", { createObjectURL: (blob: Blob) => "blob:" + urls.push(blob), revokeObjectURL: revoke });
  vi.stubGlobal("Image", class {
    naturalWidth = urls.length === 1 ? 320 : 640;
    naturalHeight = 240;
    decode = decode;
  });
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "inspect_input") return file(String(args?.path));
    if (cmd === "pick_file") return selected;
    if (cmd === "read_document") return new ArrayBuffer(args?.path === "saved.webp" ? 40 : 150);
    if (cmd === "prepare_comparison") return new ArrayBuffer((args as unknown as Uint8Array).length === 150 ? 75 : 0);
  });
});
afterEach(() => vi.unstubAllGlobals());

function mountTool() {
  return render(<SessionProvider><InputProvider><InputChooserProvider>
    <SendTo source="converter" paths={["saved.webp"]} />
    <ToolContext.Provider value={{ id: "compare", active: true }}><ImageCompare /></ToolContext.Provider>
  </InputChooserProvider></InputProvider></SessionProvider>);
}

async function openPair() {
  const view = mountTool();
  click("Send to");
  fireEvent.click(await screen.findByRole("button", { name: "Image Comparison" }));
  await screen.findByText("saved.webp");
  click("Swap sides");
  click("Open A");
  await screen.findByText("source.tiff");
  return view;
}

describe("ImageCompare · Image Comparison", () => {
  it("centers original pixel sizes and fits unequal aspect ratios independently", () => {
    const a = { width: 640, height: 320 };
    const b = { width: 320, height: 640 };
    const viewport = { width: 400, height: 300 };
    const originalScale = layoutPair(a, b, viewport, false);
    expect(originalScale[0].width).toBe(640);
    expect(originalScale[1]).toEqual({ width: 320, height: 640, left: 40, top: -170 });
    expect(layoutPair(a, b, viewport, true)).toEqual([
      { width: 400, height: 200, left: 0, top: 50 },
      { width: 150, height: 300, left: 125, top: 0 },
    ]);
  });

  it("accepts a saved conversion in either slot and measures original bytes before TIFF preview", async () => {
    const { unmount } = await openPair();
    expect(invoke).toHaveBeenCalledWith("read_document", { path: "saved.webp", limit: 64 * 1024 * 1024 });
    expect(urls.map(blob => blob.size)).toEqual([40, 75]);
    expect(screen.getByText(/640 × 240/)).toHaveTextContent("150 bytes");
    expect(screen.getByText(/320 × 240/)).toHaveTextContent("40 bytes");
    expect(screen.getByText("B is 110 bytes smaller")).toBeVisible();
    expect(screen.getByAltText("A: source.tiff")).toHaveAttribute("src", "blob:2");
    expect(screen.getByAltText("B: saved.webp")).toHaveAttribute("src", "blob:1");
    unmount();
    expect(revoke.mock.calls.flat().sort()).toEqual(["blob:1", "blob:2"]);
  });

  it("routes a second handoff directly to B without replacing A", async () => {
    mountTool();
    click("Open A");
    await screen.findByText("source.tiff");
    fireEvent.change(screen.getByRole("combobox", { name: "Incoming files" }), { target: { value: "B" } });
    click("Send to");
    fireEvent.click(await screen.findByRole("button", { name: "Image Comparison" }));
    expect(await screen.findByAltText("B: saved.webp")).toHaveAttribute("src", "blob:2");
    expect(screen.getByAltText("A: source.tiff")).toHaveAttribute("src", "blob:1");
    expect(revoke).not.toHaveBeenCalled();
  });

  it("drags the divider across the viewport and switches back to original pixels", async () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    await openPair();
    const view = screen.getByRole("region", { name: "Image preview" });
    const slider = screen.getByRole("slider", { name: "Reveal A" });
    view.setPointerCapture = vi.fn();
    view.getBoundingClientRect = () => new DOMRect(100, 0, 600, 300);
    fireEvent.pointerDown(slider, { clientX: 400, button: 0 });
    fireEvent.pointerMove(view, { clientX: 550 });
    expect(slider).toHaveAttribute("aria-valuenow", "75");
    fireEvent.lostPointerCapture(view);
    fireEvent.pointerMove(view, { clientX: 700 });
    expect(slider).toHaveAttribute("aria-valuenow", "75");
    fireEvent.change(screen.getByRole("combobox", { name: "Image scale" }), { target: { value: "original" } });
    expect(screen.getByAltText("A: source.tiff").style.width).toBe("640px");
    expect(screen.getByAltText("B: saved.webp").style.width).toBe("320px");
  });

  it("clips both layers through both reveal endpoints and links zoom and pan in both modes", async () => {
    await openPair();
    const slider = screen.getByRole("slider", { name: "Reveal A" });
    const images = screen.getAllByRole("img");
    const layers = images.map(image => image.parentElement!);
    fireEvent.keyDown(slider, { key: "Home" });
    expect(layers[0].style.clipPath).toBe("inset(0 100% 0 0)");
    expect(layers[1].style.clipPath).toBe("inset(0 0 0 0%)");
    fireEvent.keyDown(slider, { key: "End" });
    expect(layers[0].style.clipPath).toBe("inset(0 0% 0 0)");
    expect(layers[1].style.clipPath).toBe("inset(0 0 0 100%)");
    fireEvent.change(screen.getByRole("slider", { name: "Zoom" }), { target: { value: "200" } });
    const view = screen.getByRole("region", { name: "Image preview" });
    fireEvent.keyDown(view, { key: "ArrowRight" });
    for (const image of images) expect(image.style.transform).toBe("translate(20px, 0px) scale(2)");
    fireEvent.click(screen.getByRole("checkbox", { name: "Side by side" }));
    expect(screen.queryByRole("slider", { name: "Reveal A" })).toBeNull();
    for (const image of images) {
      expect(image.parentElement!.style.clipPath).toBe("");
      expect(image.style.transform).toBe("translate(20px, 0px) scale(2)");
    }
  });

  it("retains the last good pair after canceling or failing to decode a replacement", async () => {
    await openPair();
    selected = null;
    await act(async () => { click("Open B"); });
    expect(urls).toHaveLength(2);
    selected = "broken.jpg";
    decode.mockRejectedValueOnce(Error("Invalid image"));
    click("Open B");
    expect(await screen.findByRole("alert")).toHaveTextContent("broken.jpg");
    expect(screen.getByText("B is 110 bytes smaller")).toBeVisible();
    expect(revoke.mock.calls.flat()).toEqual(["blob:3"]);
    selected = "new.png";
    click("Open B");
    await screen.findByText("new.png");
    expect(revoke.mock.calls.flat()).toEqual(["blob:3", "blob:1"]);
  });

  it("discards an older decode even if it resolves last", async () => {
    let load!: Loader;
    render(<Inputs.Provider value={{
      local: vi.fn(), open: vi.fn(), failed: vi.fn(),
      register: (_, loader) => { load = loader; return () => {}; },
    }}><ToolContext.Provider value={{ id: "compare", active: true }}><ImageCompare /></ToolContext.Provider></Inputs.Provider>);
    let finish!: () => void;
    decode.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let stale!: Promise<void>;
    await act(async () => { stale = load(file("late.png")); });
    await waitFor(() => expect(decode).toHaveBeenCalledOnce());
    await act(async () => { await load(file("current.png")); });
    await act(async () => {
      finish();
      await expect(stale).rejects.toThrow(/superseded/i);
    });
    expect(screen.getByText("current.png")).toBeVisible();
    expect(revoke.mock.calls.flat()).toEqual(["blob:1"]);
  });
});
