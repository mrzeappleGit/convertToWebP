import { queueSources } from "./queueFixture";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SocialResize } from "../components/SocialResize";
import { invoke } from "../invoke";
import { SessionProvider, ToolProvider } from "../workspace/SessionProvider";
import { InputProvider } from "../workspace/InputProvider";
import { InputChooserProvider } from "../workspace/InputChooser";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
const calls = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const renderOne = vi.fn();
const drawImage = vi.fn();
let path: string | null;
let folder: string | null;

beforeEach(() => {
  vi.resetAllMocks();
  path = "C:\\album\\day.jpg";
  folder = "C:\\out";
  vi.stubGlobal("ImageData", class {
    constructor(data: Uint8ClampedArray, width: number, height: number) { Object.assign(this, { data, width, height }); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    putImageData: vi.fn(), drawImage, fillRect: vi.fn(), clearRect: vi.fn(), setTransform: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  renderOne.mockImplementation(async ({target}) => target.replace(".png", " (2).png"));
  calls.mockImplementation(async (command, args) => {
    if (command === "queue_sources") return queueSources(args);
    if (command === "queue_begin" || command === "queue_end") return;
    if (command === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (command === "pick_file") return path;
    if (command === "pick_folder") return folder;
    if (command === "preview_cutout") {
      if (args?.path === "bad.png") throw Error("Unreadable image");
      const data = new Uint8Array(72);
      data.set([4,0,0,0,2], 32);
      return data.buffer;
    }
    if (command === "variant_layout") return { crop: [1,0,2,2], dest: [0,0,args?.width,args?.height] };
    if (command === "render_variant") return renderOne(args);
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function open() {
  render(<SessionProvider><InputProvider><InputChooserProvider>
    <ToolProvider id="social" active><SocialResize /></ToolProvider>
  </InputChooserProvider></InputProvider></SessionProvider>);
  click("Open photo");
  await screen.findByText("day.jpg");
  await waitFor(() => expect(drawImage).toHaveBeenCalled());
}

describe("SocialResize · Social Media Resizer", () => {
  it("previews selected presets using native geometry, then reports both successful and failed renders", async () => {
    await open();
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 1,0,2,2,0,0,1080,1350);
    expect(renderOne).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Landscape thumbnail"));
    fireEvent.click(screen.getByLabelText("Link card"));
    change("Square horizontal focus", "100");
    change("Portrait vertical focus", "0");
    fireEvent.click(screen.getByLabelText("Story fit with padding"));
    change("Story padding color", "#de0456");
    renderOne.mockResolvedValueOnce("C:\\out\\day-Square (4).png").mockRejectedValueOnce(Error("Write denied"));
    click("Export PNGs");
    await screen.findByText("Send to");
    expect(screen.getByRole("alert")).toHaveTextContent(/Portrait.*Write denied/);
    expect(screen.getByLabelText("Saved output")).toHaveValue("C:\\out\\day-Square (4).png");
    expect(renderOne.mock.calls.map(([v]) => [v.width, v.height])).toEqual([
      [1080,1080], [1080,1350], [1080,1920], [1280,720], [1200,630],
    ]);
    expect(renderOne.mock.calls[0][0]).toMatchObject({path, focus: [1,0.5], target: "C:\\out\\day-Square.png"});
    expect(renderOne.mock.calls[1][0].focus).toEqual([0.5,0]);
    expect(renderOne.mock.calls[2][0]).toMatchObject({ fit: true, padding: [222,4,86,255] });
    expect(new Set(renderOne.mock.calls.map(([v]) => v.job)).size).toBe(5);
  });

  it("validates dimensions and duplicate or unsafe labels and protects custom crops", async () => {
    await open();
    click("Add custom size");
    for (const value of ["", "0", "-4", "2.5", "8193"]) {
      change("Custom 1 width", value);
      expect(button("Export PNGs")).toBeDisabled();
    }
    change("Custom 1 width", "540");
    change("Custom 1 height", "250");
    for (const value of ["square", "../escape", ""]) {
      change("Custom 1 label", value);
      expect(button("Export PNGs")).toBeDisabled();
    }
    change("Custom 1 label", "Banner");
    click("Open photo");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    click("Export PNGs");
    await screen.findByText("Send to");
    expect(renderOne.mock.calls[3][0]).toMatchObject({width: 540, height: 250, target: "C:\\out\\day-Banner.png"});
    change("Square width", "500");
    expect(screen.queryByText("Send to")).toBeNull();
  });

  it("protects an unchecked custom crop after exporting presets until its own export", async () => {
    await open();
    click("Add custom size");
    change("Custom 1 width", "750");
    change("Custom 1 horizontal focus", "85");
    fireEvent.click(screen.getByLabelText("Custom 1"));
    click("Export PNGs");
    await screen.findByText("Send to");
    expect(renderOne).toHaveBeenCalledTimes(3);
    path = "replacement.png";
    click("Open photo");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    fireEvent.click(screen.getByLabelText("Custom 1"));
    expect(screen.getByLabelText("Custom 1 width")).toHaveValue(750);
    expect(screen.getByLabelText("Custom 1 horizontal focus")).toHaveValue("85");
    click("Export PNGs");
    await screen.findByText("Send to");
    expect(renderOne.mock.calls.at(-1)![0]).toMatchObject({ width: 750, focus: [0.85, 0.5] });
    click("Open photo");
    expect(await screen.findByText("replacement.png")).toBeVisible();
  });

  it("clears only successfully exported edits and lets Remove discard a failed custom crop", async () => {
    await open();
    change("Square width", "420");
    click("Add custom size");
    change("Custom 1 width", "360");
    renderOne.mockImplementation(async ({ target }) => {
      if (target.includes("Custom 1")) throw Error("No space");
      return target;
    });
    click("Export PNGs");
    await screen.findByText("Send to");
    path = "replacement.png";
    click("Open photo");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    click("Remove");
    click("Open photo");
    expect(await screen.findByText("replacement.png")).toBeVisible();
  });

  it("ignores late preview responses and excludes unchecked sizes", async () => {
    await open();
    let finish!: () => void;
    calls.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ crop: [0,0,2,2], dest: [0,0,555,1080] });
    }));
    change("Square width", "555");
    change("Square width", "600");
    await waitFor(() => expect(drawImage).toHaveBeenLastCalledWith(expect.anything(), 1,0,2,2,0,0,600,1080));
    await act(async () => finish());
    expect(drawImage).not.toHaveBeenCalledWith(expect.anything(), 0,0,2,2,0,0,555,1080);
    for (const name of ["Square", "Portrait", "Story"]) fireEvent.click(screen.getByLabelText(name));
    expect(button("Export PNGs")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Square"));
    click("Export PNGs");
    await screen.findByText("Send to");
    expect(renderOne).toHaveBeenCalledTimes(1);
    expect(renderOne.mock.calls[0][0]).toMatchObject({width: 600, sourceHash: btoa("\0".repeat(32))});
  });

  it("keeps results on canceled pickers, clears stale output on failed replacement and retains edits", async () => {
    await open();
    change("Square width", "650");
    click("Export PNGs");
    await screen.findByText("Send to");
    folder = null;
    await act(async () => click("Export PNGs"));
    path = null;
    await act(async () => click("Open photo"));
    expect(button("Send to")).toBeVisible();
    path = "bad.png";
    click("Open photo");
    expect(await screen.findByRole("alert")).toHaveTextContent("Unreadable image");
    expect(screen.queryByText("Send to")).toBeNull();
    expect(screen.getByText("day.jpg")).toBeVisible();
    expect(screen.getByLabelText("Square width")).toHaveValue(650);
  });

  it("cancels an active batch and keeps the files already published", async () => {
    await open();
    let finish!: () => void;
    renderOne.mockResolvedValueOnce("one.png").mockImplementationOnce(() => new Promise((_,reject) => {
      finish = () => reject(Error("Canceled"));
    }));
    click("Export PNGs");
    await waitFor(() => expect(renderOne).toHaveBeenCalledTimes(2));
    click("Cancel");
    expect(calls).toHaveBeenCalledWith("cancel_job", { job: renderOne.mock.calls[1][0].job });
    await act(async () => finish());
    expect(renderOne).toHaveBeenCalledTimes(2);
    expect(button("Send to")).toBeVisible();
    expect(screen.getByText(/Saved: one.png/)).toBeVisible();
  });
});
