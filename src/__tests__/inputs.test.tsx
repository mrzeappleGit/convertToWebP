import { queueSources } from "./queueFixture";
import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "../invoke";
import type { Input, ToolId } from "../workspace/catalog";
import { InputProvider } from "../workspace/InputProvider";
import { useOpenInput } from "../workspace/inputs";
import { SessionProvider } from "../workspace/SessionProvider";
import { useWorkspace } from "../workspace/session";
import { Workspace } from "../workspace/Workspace";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("../components/VideoCompressor", () => ({
  VideoCompressor: () => { throw Error("Failed to initialize"); },
}));
const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: {}, getDocument }));
const file = (path: string): Input => ({ path, kind: "file", hasImages: false });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter(([name]) => cmd === name);

function setup() {
  let open!: ReturnType<typeof useOpenInput>;
  let session!: ReturnType<typeof useWorkspace>;
  function Probe() {
    open = useOpenInput();
    session = useWorkspace();
    return <Workspace onTitle={() => {}} />;
  }
  const { container } = render(<StrictMode><SessionProvider><InputProvider><Probe /></InputProvider></SessionProvider></StrictMode>);
  async function request(id: ToolId, input: Input, confirm?: string) {
    let result: boolean | undefined;
    act(() => { void open(id, input).then(ok => { result = ok; }); });
    if (confirm) click(confirm);
    await waitFor(() => expect(result).toBeDefined());
    return result;
  }
  return { container, request, recent: () => session.prefs.recent };
}

const readFile = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  readFile.mockResolvedValue("first");
  vi.stubGlobal("Image", class {
    width = 600;
    height = 400;
    onload = () => {};
    onerror = () => {};
    set src(url: string) {
      if (url.endsWith("broken")) { this.onerror(); return; }
      if (url.endsWith("second")) this.width = 800;
      this.onload();
    }
  });
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "queue_sources") return queueSources(args);
    if (cmd === "queue_begin" || cmd === "queue_end") return;
    if (cmd === "inspect_input") return file(String(args?.path));
    if (cmd === "read_file_base64") return readFile(args?.path);
    if (cmd === "convert_images") return { filesProcessed: 1, inputSizeBytes: 600, outputSizeBytes: 300, outputPaths: ["new.webp"] };
    if (cmd === "preview_rename") return [{ original: "a", renamed: "a-new", changed: true }];
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("mounts once under StrictMode and reloads each explicit PDF output even at identical paths", async () => {
  const { request, recent } = setup();
  const page = file("book-page.png");
  expect(await request("crop", page)).toBe(true);
  expect(screen.getByText("600×400")).toBeVisible();
  click("Go Home");
  readFile.mockResolvedValueOnce("second");
  expect(await request("crop", page)).toBe(true);
  expect(screen.getByText("800×400")).toBeVisible();
  expect(readFile).toHaveBeenCalledTimes(2);
  expect(recent()).toEqual([{ path: page.path, tool: "crop", at: expect.any(Number) }]);
  expect(await request("text", page)).toBe(false);
  expect(screen.getAllByRole("tab")).toHaveLength(1);
});

it("retains crop and history on cancel or failed decode after confirmation, then releases the lock", async () => {
  const { request, recent } = setup();
  await request("crop", file("photo.png"));
  const previous = recent();
  const x = screen.getAllByRole("spinbutton")[0];
  type(x, "15");
  expect(await request("crop", file("photo.png"), "Keep editing")).toBe(false);
  expect(readFile).toHaveBeenCalledOnce();
  readFile.mockResolvedValueOnce("broken");
  expect(await request("crop", file("bad.png"), "Discard and replace")).toBe(false);
  expect(screen.getByRole("alert")).toHaveTextContent("bad.png");
  expect(x).toHaveValue(15);
  expect(recent()).toEqual(previous);
  expect(await request("crop", file("ok.png"), "Discard and replace")).toBe(true);
  expect(x).toHaveValue(0);
  click("Close Image Crop");
  expect(screen.queryByRole("tab")).toBeNull();
});

it("guards the mapping picker and clears completed and draft geometry only on success", async () => {
  const { request, container } = setup();
  await request("svg", file("map.png"));
  const place = () => fireEvent.click(container.querySelector("canvas")!, { clientX: 80, clientY: 90 });
  place();
  click("Polygon");
  place();
  vi.mocked(invoke).mockResolvedValueOnce("next.png");
  click(/Load Image/);
  fireEvent.click(await screen.findByText("Keep editing"));
  expect(screen.getByText(/1 so far/)).toBeVisible();
  expect(readFile).toHaveBeenCalledOnce();
  expect(await request("svg", file("new.png"), "Discard and replace")).toBe(true);
  expect(screen.getByText(/0 so far/)).toBeVisible();
  click("Close Image Mapping");
  expect(screen.queryByRole("tab")).toBeNull();
});

it("blocks competing requests and close while a hidden target is loading", async () => {
  const { request } = setup();
  let finish!: (data: string) => void;
  readFile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const first = request("crop", file("busy.png"));
  await waitFor(() => expect(readFile).toHaveBeenCalledOnce());
  click("Go Home");
  expect(await request("crop", file("other.png"))).toBe(false);
  click("Stay here");
  click("Close Image Crop");
  click("Go to Image Crop");
  expect(screen.getByRole("tabpanel")).toHaveAttribute("inert");
  await act(async () => { finish("first"); });
  expect(await first).toBe(true);
  expect(readFile).toHaveBeenCalledOnce();
  expect(screen.getByRole("tabpanel")).not.toHaveAttribute("inert");
});

it("releases transfer protection after a failed first mount", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { request, recent } = setup();
  expect(await request("vcompress", file("video.mp4"))).toBe(false);
  expect(screen.getByRole("tabpanel")).toHaveTextContent("Failed to initialize");
  expect(screen.getByRole("tab")).toHaveAttribute("aria-busy", "false");
  expect(recent()).toEqual([]);
  click("Close Video Compressor");
  expect(screen.queryByRole("tab")).toBeNull();
});

it("recovers from canceled and unreadable picker paths, remembers only an inspected source", async () => {
  const { recent } = setup();
  click("Video");
  click("Video Converter");
  const field = await screen.findByPlaceholderText(/Select a video/);
  const [source, dest] = screen.getAllByRole("button", { name: /Browse/ });
  vi.mocked(invoke).mockResolvedValueOnce(null).mockResolvedValueOnce("missing.mp4")
    .mockRejectedValueOnce(Error("Access denied")).mockResolvedValueOnce("clip.mp4");
  await act(async () => { fireEvent.click(source); });
  expect(calls("inspect_input")).toHaveLength(0);
  await act(async () => { fireEvent.click(source); });
  expect(screen.getByRole("alert")).toHaveTextContent("Access denied");
  expect(recent()).toEqual([]);
  await act(async () => { fireEvent.click(source); });
  expect(field).toHaveValue("clip.mp4");
  vi.mocked(invoke).mockResolvedValueOnce("out");
  await act(async () => { fireEvent.click(dest); });
  expect(screen.getByPlaceholderText(/Same as source/)).toHaveValue("out");
  expect(calls("inspect_input")).toHaveLength(2);
  expect(recent().map(r => r.path)).toEqual(["clip.mp4"]);
  expect(calls("convert_video")).toHaveLength(0);
});

it("clears conflicting renamer paths and the old preview in both directions", async () => {
  const { request } = setup();
  const folder: Input = { path: "folder", kind: "folder", hasImages: false };
  await request("renamer", folder);
  click("Preview rename");
  await screen.findByText("a-new");
  const single = screen.getByPlaceholderText(/Or a single/);
  type(single, "other.txt");
  fireEvent.keyDown(single, { key: "Enter" });
  fireEvent.blur(single);
  await waitFor(() => expect(screen.queryByText("a-new")).toBeNull());
  expect(calls("inspect_input")).toHaveLength(1);
  expect(screen.getByPlaceholderText(/Folder path/)).toHaveValue("");
  expect(single).toHaveValue("other.txt");
  await request("renamer", folder);
  expect(single).toHaveValue("");
});

it("rejects mismatched typed renamer sources before they can change history or rename any files", async () => {
  const { request, recent } = setup();
  await request("renamer", file("old.txt"));
  const previous = recent();
  vi.mocked(invoke).mockResolvedValueOnce({ path: "whole-folder", kind: "folder", hasImages: false });
  type(screen.getByPlaceholderText(/Or a single/), "whole-folder");
  await act(async () => { click(/Rename Files/); });
  expect(calls("execute_rename")).toHaveLength(0);
  expect(screen.getByRole("alert")).toHaveTextContent(/single file/i);
  expect(recent()).toEqual(previous);
  type(screen.getByPlaceholderText(/Folder path/), "other.txt");
  await act(async () => { click(/Rename Files/); });
  expect(calls("execute_rename")).toHaveLength(0);
  expect(screen.getByRole("alert")).toHaveTextContent(/folder/i);
  expect(recent()).toEqual(previous);
});

it("clears the video source on Enter without inspecting or recording a blank path", async () => {
  const { request, recent } = setup();
  await request("video", file("old.mp4"));
  const previous = recent();
  const field = screen.getByPlaceholderText(/Select a video/);
  type(field, "");
  await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
  expect(field).toHaveValue("");
  expect(localStorage.getItem("cipherloom.video.src")).toBe(JSON.stringify(""));
  expect(screen.getByRole("button", { name: /Convert$/ })).toBeDisabled();
  expect(calls("inspect_input")).toHaveLength(0);
  expect(recent()).toEqual(previous);
});

it("commits the typed path once on a direct Convert click and never runs stale input", async () => {
  const { request, recent } = setup();
  await request("video", file("old.mp4"));
  const field = screen.getByPlaceholderText(/Select a video/);
  const run = screen.getByRole("button", { name: /Convert$/ });
  field.focus();
  type(field, "new.mov");
  type(screen.getByPlaceholderText(/Same as source/), "out");
  expect(calls("inspect_input")).toHaveLength(0);
  if (fireEvent.mouseDown(run)) fireEvent.blur(field, { relatedTarget: run });
  fireEvent.click(run);
  await waitFor(() => expect(calls("convert_video")).toHaveLength(1));
  expect(calls("inspect_input")).toHaveLength(1);
  expect(calls("convert_video")[0][1]).toMatchObject({ args: { sourcePath: "new.mov" } });
  expect(recent().map(r => r.path)).toEqual(["new.mov", "old.mp4"]);
  type(field, "bad.png");
  fireEvent.click(run);
  await screen.findByRole("alert");
  expect(calls("convert_video")).toHaveLength(1);
  expect(recent()).toHaveLength(2);
});

it("joins an in-flight blur commit when Run is clicked, without converting the old queue", async () => {
  localStorage.setItem("cipherloom.converter.destPath", JSON.stringify("output"));
  const { request } = setup();
  vi.mocked(invoke).mockResolvedValueOnce([{ name: "old.jpg", size: 555 }]);
  await request("converter", file("old.jpg"));
  let finish!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(file("new.jpg")); }))
    .mockResolvedValueOnce([{ path: "new.jpg", name: "new.jpg", size: 600 }]);
  const field = screen.getByPlaceholderText(/Drop a folder/);
  type(field, "new.jpg");
  fireEvent.blur(field);
  click(/Run/);
  expect(calls("convert_images")).toHaveLength(0);
  await act(async () => { finish(); });
  expect(calls("inspect_input")).toHaveLength(1);
  expect(calls("convert_images")).toHaveLength(1);
  expect(calls("convert_images")[0][1]).toMatchObject({ args: { sourcePath: "new.jpg" } });
  expect(screen.getByText("new.jpg")).toBeVisible();
});

it("ignores late restored queues and retains the last explicit queue on failure", async () => {
  localStorage.setItem("cipherloom.converter.sourcePath", JSON.stringify("stale.jpg"));
  localStorage.setItem("cipherloom.converter.destPath", JSON.stringify("out"));
  let finish!: () => void;
  const stale = new Promise(resolve => { finish = () => resolve([{ name: "stale.jpg", size: 500 }]); });
  vi.mocked(invoke).mockImplementation(async (_, args) => {
    if (args?.sourcePath === "stale.jpg") return stale;
    if (args?.sourcePath === "bad.jpg") throw Error("read failed");
    return [{ name: "current.jpg", size: 125 }];
  });
  const { request, recent } = setup();
  click("Image Converter");
  await waitFor(() => expect(calls("list_source_files").length).toBeGreaterThan(0));
  expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
  expect(await request("converter", file("current.jpg"))).toBe(true);
  expect(screen.getByRole("button", { name: /Run/ })).toBeEnabled();
  await act(async () => { finish(); });
  expect(await request("converter", file("bad.jpg"))).toBe(false);
  expect(screen.getByText("current.jpg")).toBeVisible();
  expect(screen.getByPlaceholderText(/Drop a folder/)).toHaveValue("current.jpg");
  expect(recent().map(r => r.path)).toEqual(["current.jpg"]);
});

it("stages PDF first-page rendering and releases obsolete, failed and closed documents", async () => {
  readFile.mockResolvedValue("YWJj");
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,YWJj");
  function stage(broken = false) {
    const destroy = vi.fn().mockResolvedValue(undefined);
    const pg = { getViewport: () => ({ width: 30, height: 20 }),
      render: () => ({ promise: broken ? Promise.reject(Error("render failed")) : Promise.resolve() }) };
    getDocument.mockReturnValueOnce({ promise: Promise.resolve({ getPage: async () => pg, numPages: 2, destroy }) });
    return destroy;
  }
  const { request } = setup();
  const old = stage(), bad = stage(true), cleared = stage(), latest = stage();
  expect(await request("pdf", file("old.pdf"))).toBe(true);
  expect(await request("pdf", file("bad.pdf"))).toBe(false);
  expect(bad).toHaveBeenCalledOnce();
  expect(old).not.toHaveBeenCalled();
  expect(screen.getByPlaceholderText(/Select a PDF/)).toHaveValue("old.pdf");
  expect(await request("pdf", file("new.pdf"))).toBe(true);
  expect(old).toHaveBeenCalledOnce();
  const field = screen.getByPlaceholderText(/Select a PDF/);
  type(field, "");
  await act(async () => { fireEvent.blur(field); });
  expect(cleared).toHaveBeenCalledOnce();
  expect(screen.getByText("Select a PDF to preview")).toBeVisible();
  expect(screen.queryByText(/Page 1/)).toBeNull();
  expect(await request("pdf", file("latest.pdf"))).toBe(true);
  click("Close PDF to Image");
  expect(latest).toHaveBeenCalledOnce();
});
