import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../App";
import { VideoConverter } from "../components/VideoConverter";
import { invoke } from "../invoke";
import { SessionProvider, ToolProvider } from "../workspace/SessionProvider";
import { useGuard, useToolStatus, useWorkspace } from "../workspace/session";

const { onCloseRequested, listen, close } = vi.hoisted(() => ({
  onCloseRequested: vi.fn(), listen: vi.fn(), close: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onCloseRequested, close }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("../invoke", () => ({ invoke: vi.fn() }));

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const edit = (value: string) => fireEvent.change(screen.getByRole("textbox"), { target: { value } });
const copy = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("isTauri", true);
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
  onCloseRequested.mockResolvedValue(vi.fn());
  listen.mockResolvedValue(vi.fn());
  vi.stubGlobal("Image", class {
    width = 600;
    height = 400;
    onload = () => {};
    set src(_: string) { this.onload(); }
  });
  vi.mocked(invoke).mockImplementation(async cmd => ({
    pick_file: "map.png", read_file_base64: "bytes", save_file_dialog: "file.svg",
    inspect_input: { path: "map.png", kind: "file", hasImages: false },
    check_for_updates: { available: true, downloadUrl: "mock" },
  })[cmd]);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function nativeClose() {
  await waitFor(() => expect(onCloseRequested).toHaveBeenCalledOnce());
  const preventDefault = vi.fn();
  let pending!: Promise<void>;
  act(() => { pending = onCloseRequested.mock.calls[0][0]({ preventDefault }); });
  return { pending, preventDefault };
}

it("prevents a repeated native quit, naming both hidden drafts once, and keeps both on cancel", async () => {
  const { container } = render(<App />);
  click("Design");
  click("Image Mapping");
  fireEvent.click(await screen.findByText(/Load Image/));
  await screen.findByText(/Click to place/);
  fireEvent.click(container.querySelector("canvas")!, { clientX: 50, clientY: 80 });
  click("Text");
  click("Text Formatter");
  await screen.findByPlaceholderText(/Type or paste/);
  edit("unsaved");
  click("Go Home");
  click("Close");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  const first = await nativeClose();
  const second = await nativeClose();
  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toHaveTextContent("Image Mapping");
  expect(dialog).toHaveTextContent("Text Formatter");
  expect(screen.getByText("Keep editing")).toHaveFocus();
  click("Keep editing");
  await Promise.all([first.pending, second.pending]);
  expect(first.preventDefault).toHaveBeenCalledOnce();
  expect(second.preventDefault).toHaveBeenCalledOnce();
  expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(["Image Mapping", "Text Formatter"]);
  click("Close Text Formatter");
  await act(async () => { click(/Discard/); });
  expect(screen.queryByRole("tab", { name: "Text Formatter" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Image Mapping" })).toBeVisible();
});

it("protects the right Diff Checker draft on quit and update when the default left slot is clean", async () => {
  render(<App />);
  click("Developer");
  click("Diff Checker");
  fireEvent.change(await screen.findByLabelText("Right text"), { target: { value: "unsaved" } });
  click("Go Home");
  const quit = await nativeClose();
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Diff Checker");
  click("Keep editing");
  await quit.pending;
  expect(quit.preventDefault).toHaveBeenCalledOnce();
  click("Menu");
  click(/About|Update Available/);
  fireEvent.click(await screen.findByText(/Install Update/));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Diff Checker");
  click("Keep editing");
  expect(invoke).not.toHaveBeenCalledWith("download_and_install_update", expect.anything());
});

it("tracks only a successful copy of this text and mode, including clipboard failure", async () => {
  render(<App />);
  click("Text");
  click("Text Formatter");
  await screen.findByPlaceholderText(/Type or paste/);
  edit("A");
  copy.mockRejectedValueOnce(new Error("denied"));
  await act(async () => { click(/Copy result/); });
  click("Close Text Formatter");
  click("Keep editing");
  await act(async () => { click(/Copy result/); });
  const clean = await nativeClose();
  await clean.pending;
  expect(clean.preventDefault).not.toHaveBeenCalled();
  click("UPPERCASE");
  click("Close Text Formatter");
  click("Keep editing");
  await act(async () => { click(/Copy result/); });
  edit("B");
  click("Close Text Formatter");
  click("Keep editing");
  click(/Clear/);
  click("Close Text Formatter");
  expect(screen.queryByRole("tab")).toBeNull();
});

it("export saves completed paths but protects an unfinished polygon", async () => {
  const { container } = render(<App />);
  click("Design");
  click("Image Mapping");
  fireEvent.click(await screen.findByText(/Load Image/));
  await screen.findByText(/Click to place/);
  const place = () => fireEvent.click(container.querySelector("canvas")!, { clientX: 50, clientY: 80 });
  place();
  click("Polygon");
  place();
  await act(async () => { click("Export SVG"); });
  expect(invoke).toHaveBeenCalledWith("write_string_to_file", expect.anything());
  click("Close Image Mapping");
  click("Keep editing");
  click("Clear");
  click("Close Image Mapping");
  expect(screen.queryByRole("tab")).toBeNull();
});

it("warns only for changed crop coordinates until a successful save", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,crop");
  render(<App />);
  click("Image Crop");
  fireEvent.click(await screen.findByText(/Load Image/));
  await screen.findByText(/drag edges/);
  const field = screen.getAllByRole("spinbutton")[0];
  fireEvent.change(field, { target: { value: "10" } });
  vi.mocked(invoke).mockRejectedValueOnce(new Error("failed"));
  await act(async () => { click(/Save Cropped/); });
  click("Close Image Crop");
  click("Keep editing");
  let complete!: (path: string) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  click(/Save Cropped/);
  const attempt = await nativeClose();
  await attempt.pending;
  expect(attempt.preventDefault).toHaveBeenCalledOnce();
  click("Stay here");
  fireEvent.change(field, { target: { value: "20" } });
  await act(async () => { complete("saved.png"); });
  click("Close Image Crop");
  click("Keep editing");
  fireEvent.change(field, { target: { value: "10" } });
  click("Close Image Crop");
  expect(screen.queryByRole("tab")).toBeNull();
});

it("requires consent before a mocked install, locks the workspace and releases it on failure", async () => {
  const { container } = render(<App />);
  click("Text");
  click("Text Formatter");
  await screen.findByPlaceholderText(/Type or paste/);
  edit("work");
  click("Go Home");
  click("Menu");
  click(/About|Update Available/);
  fireEvent.click(await screen.findByText(/Install Update/));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Text Formatter");
  expect(invoke).not.toHaveBeenCalledWith("download_and_install_update", expect.anything());
  let fail!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject("mock failure"); }));
  await act(async () => { click("Discard and install"); });
  expect(invoke).toHaveBeenCalledWith("download_and_install_update", { url: "mock" });
  expect(container.querySelector(".ws-shell")).toHaveAttribute("inert");
  const attempt = await nativeClose();
  await attempt.pending;
  expect(attempt.preventDefault).toHaveBeenCalledOnce();
  await act(async () => { fail(); });
  expect(container.querySelector(".ws-shell")).not.toHaveAttribute("inert");
  click("Done");
  click("Close Text Formatter");
  click("Keep editing");
});

it.each(["search", "About", "Licenses", "chooser", "drawer"])("keeps %s on Stay here and dismisses it on Go to", async overlay => {
  vi.stubGlobal("innerWidth", 800);
  render(<App />);
  click("File Renamer");
  const preview = await screen.findByText("Preview rename");
  let finish!: (items: []) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(preview);
  click("Go Home");
  if (overlay === "search") click("Find a tool");
  else if (overlay === "drawer") click("Open navigation");
  else if (overlay === "chooser") {
    click("Browse");
    click("File");
    await screen.findByText("map.png");
  } else {
    click("Menu");
    click(new RegExp(overlay));
    if (overlay === "About") await screen.findByText(/Install Update/);
  }
  const name = screen.getByRole("dialog").textContent;
  await (await nativeClose()).pending;
  click("Stay here");
  expect(screen.getByRole("dialog").textContent).toBe(name);
  expect(preview).not.toBeVisible();
  await (await nativeClose()).pending;
  click("Go to File Renamer");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(preview).toBeVisible();
  await act(async () => { finish([]); });
});

it("busy hidden preview blocks quit and update installation, offering navigation", async () => {
  let finish!: (items: []) => void;
  render(<App />);
  click("File Renamer");
  const preview = await screen.findByText("Preview rename");
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(preview);
  click("Go Home");
  expect(screen.getByRole("tab", { name: "File Renamer" })).toHaveAttribute("aria-busy", "true");
  const attempt = await nativeClose();
  await attempt.pending;
  expect(attempt.preventDefault).toHaveBeenCalledOnce();
  click("Stay here");
  click("Menu");
  click(/About|Update Available/);
  fireEvent.click(await screen.findByText(/Install Update/));
  click(/Go to File Renamer/);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("download_and_install_update", expect.anything());
  expect(preview).toBeVisible();
  await act(async () => { finish([]); });
  expect(screen.queryByRole("tab", { busy: true })).toBeNull();
});

it("checks the target for replace and protects transfers before a tool mounts", async () => {
  let guard!: ReturnType<typeof useGuard>;
  let session!: ReturnType<typeof useWorkspace>;
  function Probe() {
    guard = useGuard();
    session = useWorkspace();
    useToolStatus(false, true);
    return null;
  }
  render(<SessionProvider><ToolProvider id="svg" active={false}><Probe /></ToolProvider></SessionProvider>);
  await expect(guard("replace", "text")).resolves.toBe(true);
  let pending!: Promise<boolean>;
  act(() => { pending = guard("replace", "svg"); });
  click("Keep editing");
  await expect(pending).resolves.toBe(false);
  act(() => { session.setTransferring("video", true); });
  await act(async () => { expect(await guard("quit")).toBe(false); });
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Video Converter");
});

it("disposes both delayed video listeners exactly once after StrictMode unmount", async () => {
  const registrations: Array<() => void> = [];
  const cleanups: ReturnType<typeof vi.fn>[] = [];
  listen.mockImplementation(() => new Promise(resolve => {
    const unsubscribe = vi.fn();
    cleanups.push(unsubscribe);
    registrations.push(() => resolve(unsubscribe));
  }));
  const { unmount } = render(<StrictMode><VideoConverter /></StrictMode>);
  await waitFor(() => expect(listen.mock.calls.map(([name]) => name)).toEqual(
    expect.arrayContaining(["ffmpeg-log", "ffmpeg-log-progress"])));
  unmount();
  await act(async () => { registrations.forEach(resolve => resolve()); });
  for (const cleanup of cleanups) expect(cleanup).toHaveBeenCalledOnce();
});
