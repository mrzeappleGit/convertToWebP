import { queueSources } from "./queueFixture";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "../invoke";
import type { ToolId } from "../workspace/catalog";
import { InputChooserProvider } from "../workspace/InputChooser";
import { InputProvider } from "../workspace/InputProvider";
import { useOpenInput } from "../workspace/inputs";
import { SessionProvider } from "../workspace/SessionProvider";
import { Workspace } from "../workspace/Workspace";
import { SendTo } from "../workspace/SendTo";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: Promise.resolve({
    numPages: 2, destroy: async () => {},
    getPage: async () => ({
      getViewport: () => ({ width: 30, height: 20 }),
      render: () => ({ promise: Promise.resolve() }),
    }),
  }) }),
}));

const jobs = [
  { id: "converter", name: "Image Converter", run: /Run$/, input: "C:/in", output: "C:/out/new-name-2.webp" },
  { id: "crop", name: "Image Crop", run: /Save Cropped$/, input: "photo.png", output: "Error reports\\crop.png" },
  { id: "pdf", name: "PDF to Image", run: /Convert PDF$/, input: "book.pdf", output: "C:/out/page.webp" },
  { id: "video", name: "Video Converter", run: /Convert$/, input: "clip.mov", output: "C:/out/encoded.mp4" },
  { id: "vcompress", name: "Video Compressor", run: /Compress$/, input: "movie.avi", output: "C:/out/small.mp4" },
] as const;
const click = (name: RegExp | string) => fireEvent.click(screen.getByRole("button", { name }));
const send = () => screen.queryByRole("button", { name: "Send to" });
const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.setItem("cipherloom.converter.destPath", JSON.stringify("C:/out"));
  vi.stubGlobal("Image", class {
    width = 600;
    height = 400;
    onload = () => {};
    set src(_: string) { this.onload(); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,YWJj");
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "queue_sources") return queueSources(args);
    if (cmd === "queue_begin" || cmd === "queue_end") return;
    switch (cmd) {
      case "inspect_input": return { path: args?.path, kind: "file", hasImages: false };
      case "read_file_base64": return "YWJj";
      case "list_source_files": return args?.sourcePath === "C:/in"
        ? [{ path: "C:/in/A.jpg", name: "A.jpg", size: 600 }, { path: "C:/in/B.jpg", name: "B.jpg", size: 400 }]
        : [{ name: "crop.png", size: 300 }];
      case "convert_images": return { filesProcessed: 1, totalFiles: 1, inputSizeBytes: 500, outputSizeBytes: 125,
        outputPaths: [(args?.args as { sourcePath: string }).sourcePath.endsWith("A.jpg") ? "C:\\out\\new-name.webp" : "C:/out/new-name-2.webp"] };
      case "save_base64_image": return "Error reports\\crop.png";
      case "save_pdf_page_image": return "C:/out/page.webp";
      case "convert_video": return "C:/out/encoded.mp4";
      case "compress_video": return { outputPath: "C:/out/small.mp4", inputSizeBytes: 80000000, outputSizeBytes: 24000000,
        targetSizeBytes: 26214400, videoKbps: 3000, audioKbps: 128, resolution: "1920x1080", durationSecs: 60 };
      default: throw Error("Unexpected command " + cmd);
    }
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function setup() {
  let open!: ReturnType<typeof useOpenInput>;
  function Shell() {
    open = useOpenInput();
    return <Workspace onTitle={() => {}} />;
  }
  render(<SessionProvider><InputProvider><InputChooserProvider><Shell /></InputChooserProvider></InputProvider></SessionProvider>);
  return async (id: ToolId, path: string) => {
    let loaded: boolean | undefined;
    const folder = path === "C:/in";
    act(() => { void open(id, { path, kind: folder ? "folder" : "file", hasImages: folder }).then(ok => { loaded = ok; }); });
    await waitFor(() => expect(loaded).toBe(true));
  };
}

it("offers each saved path once, preserving first occurrence and distinguishing equal file names", () => {
  const paths = ["a/photo.webp", "a/photo.webp", "b/photo.webp"];
  const { rerender } = render(<SendTo source="converter" paths={paths} />);
  const picker = screen.getByRole("combobox");
  expect(screen.getAllByRole("option")).toHaveLength(2);
  expect(picker).toHaveAttribute("title", paths[0]);
  change(picker, screen.getAllByRole<HTMLOptionElement>("option")[1].value);
  expect(picker).toHaveAttribute("title", paths[2]);
  rerender(<SendTo source="converter" paths={paths.slice(0, 2)} />);
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByText(/Saved: a\/photo.webp/)).toBeVisible();
});

it.each(jobs)("$name offers only the selected saved path, excludes itself and survives cancellation", async job => {
  await setup()(job.id, job.input);
  expect(send()).toBeNull();
  await act(async () => { click(job.run); });
  expect(send()).toBeVisible();
  if (job.id === "converter") {
    const conversions = vi.mocked(invoke).mock.calls.filter(([name]) => name === "convert_images");
    expect(conversions.map(([, request]) => (request?.args as { sourcePath: string }).sourcePath))
      .toEqual(["C:/in/A.jpg", "C:/in/B.jpg"]);
    expect(screen.getByText(/2 files · saved 75%/)).toBeVisible();
    const picker = screen.getByRole("combobox", { name: /output/i });
    expect(picker).toHaveDisplayValue("new-name.webp");
    change(picker, screen.getByRole<HTMLOptionElement>("option", { name: "new-name-2.webp" }).value);
  }
  expect(invoke).not.toHaveBeenCalledWith("inspect_input", expect.anything());
  await act(async () => { click("Send to"); });
  expect(invoke).toHaveBeenCalledWith("inspect_input", { path: job.output });
  const dialog = within(screen.getByRole("dialog", { name: "Choose a tool" }));
  expect(dialog.queryByRole("button", { name: job.name })).toBeNull();
  expect(dialog.getByRole("button", { name: "File Renamer" })).toBeVisible();
  click("Cancel");
  expect(screen.getByRole("tab", { selected: true })).toHaveAccessibleName(job.name);
  expect(send()).toBeVisible();
});

it.each(jobs)("$name removes stale actions on a new input and during and after a failed retry", async job => {
  const load = setup();
  await load(job.id, job.input);
  await act(async () => { click(job.run); });
  expect(send()).toBeVisible();
  if (job.id !== "crop") {
    change(screen.getByDisplayValue(job.input), "another-file");
    expect(send()).toBeNull();
  }
  await load(job.id, job.input);
  expect(send()).toBeNull();
  await act(async () => { click(job.run); });
  expect(send()).toBeVisible();
  let fail!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject("Disk full"); }));
  await act(async () => { click(job.run); });
  expect(send()).toBeNull();
  await act(async () => { fail(); });
  expect(screen.getAllByText(/Disk full/).length).toBeGreaterThan(0);
  expect(send()).toBeNull();
});

it("discards the saved page action when moving to another PDF page", async () => {
  await setup()("pdf", "book.pdf");
  await act(async () => { click(/Convert PDF$/); });
  expect(send()).toBeVisible();
  await act(async () => { click("›"); });
  expect(screen.getByText("Page 2 / 2")).toBeVisible();
  expect(send()).toBeNull();
});

it("invalidates a crop edited after saving or while the write is still pending", async () => {
  await setup()("crop", "photo.png");
  await act(async () => { click(/Save Cropped$/); });
  expect(send()).toBeVisible();
  const width = screen.getAllByRole("spinbutton")[2];
  change(width, "350");
  expect(send()).toBeNull();
  let finish!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve("old.png"); }));
  click(/Save Cropped$/);
  change(width, "300");
  await act(async () => { finish(); });
  expect(width).toHaveValue(300);
  expect(send()).toBeNull();
});

it("sends the crop into the open converter without resetting its options, running it or closing the sender", async () => {
  const load = setup();
  await load("converter", "C:/in");
  change(screen.getByRole("slider"), "64");
  await load("crop", "photo.png");
  await act(async () => { click(/Save Cropped$/); });
  await act(async () => { click("Send to"); });
  await act(async () => { click("Image Converter"); });
  expect(screen.getByRole("tab", { selected: true })).toHaveAccessibleName("Image Converter");
  expect(screen.getByPlaceholderText(/Drop a folder/)).toHaveValue("Error reports\\crop.png");
  expect(screen.getByRole("slider")).toHaveValue("64");
  expect(invoke).not.toHaveBeenCalledWith("convert_images", expect.anything());
  fireEvent.click(screen.getByRole("tab", { name: "Image Crop" }));
  expect(send()).toBeVisible();
});
