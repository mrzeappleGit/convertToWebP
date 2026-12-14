import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "../App";
import { invoke } from "../invoke";
import { InputChooserProvider } from "../workspace/InputChooser";
import { useChooseInput } from "../workspace/chooser";
import { InputProvider } from "../workspace/InputProvider";
import { SessionProvider } from "../workspace/SessionProvider";

const { onDragDropEvent, onCloseRequested } = vi.hoisted(() => ({
  onDragDropEvent: vi.fn(), onCloseRequested: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({
  onDragDropEvent, onCloseRequested,
}) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../invoke", () => ({ invoke: vi.fn() }));

const storageKey = "cipherloom.workspace.v1";
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const press = (key: string, modifiers = {}) => fireEvent.keyDown(document.activeElement!, { key, ...modifiers });
const search = () => screen.getByRole("combobox", { name: /find a tool/i });
const type = (value: string) => fireEvent.change(search(), { target: { value } });
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === cmd);
const drop = async (...paths: string[]) => {
  await waitFor(() => expect(onDragDropEvent).toHaveBeenCalledOnce());
  await act(async () => onDragDropEvent.mock.calls[0][0]({ payload: { type: "drop", paths } }));
};
const chooseTool = (name: string) => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("isTauri", true);
  onDragDropEvent.mockResolvedValue(vi.fn());
  onCloseRequested.mockResolvedValue(vi.fn());
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "pick_folder") return "/photos";
    if (cmd === "pick_file") return "C:\\photos\\logo.PNG";
    if (cmd === "inspect_input") {
      if (args?.path === "gone.png") throw Error("File missing");
      const folder = args?.path === "/photos";
      return { path: args?.path, kind: folder ? "folder" : "file", hasImages: folder };
    }
    if (cmd === "list_source_files") return [{ name: "logo.PNG", size: 20 }];
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each(["Win32", "Linux x86_64", "MacIntel"])("opens from the editor on %s and restores focus on Escape", async platform => {
  vi.stubGlobal("navigator", { platform });
  render(<StrictMode><App /></StrictMode>);
  click("Text");
  click("Text Formatter");
  const editor = await screen.findByPlaceholderText(/Type or paste/);
  editor.focus();
  const shortcut = platform === "MacIntel" ? { metaKey: true } : { ctrlKey: true };
  expect(press("a", shortcut)).toBe(true);
  expect(press("k", { ...shortcut, shiftKey: true })).toBe(true);
  if (platform === "MacIntel") expect(press("k", { ctrlKey: true })).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(press("k", shortcut)).toBe(false);
  expect(search()).toHaveFocus();
  press("k", shortcut);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  press("Tab", { shiftKey: true });
  expect(button("Close search")).toHaveFocus();
  press("Tab");
  expect(search()).toHaveFocus();
  press("Escape");
  expect(editor).toHaveFocus();
});

it("highlights favorites first, moves and scrolls selection, and opens on Enter without processing", async () => {
  localStorage.setItem(storageKey, JSON.stringify({ favorites: ["renamer", "converter"] }));
  render(<App />);
  click("Find a tool");
  const selected = () => screen.getByRole("option", { selected: true });
  expect(selected()).toHaveTextContent("File Renamer");
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  press("ArrowDown");
  expect(selected()).toHaveTextContent("Image Converter");
  expect(search()).toHaveAttribute("aria-activedescendant", selected().id);
  expect(scroll.mock.contexts).toContain(selected());
  press("ArrowUp");
  expect(selected()).toHaveTextContent("File Renamer");
  type("zzzz");
  expect(screen.getByRole("status")).toHaveTextContent(/no tools/i);
  press("Enter");
  expect(search()).toHaveFocus();
  type("resize webp");
  expect(screen.getAllByRole("option")).toHaveLength(2);
  expect(selected()).toHaveTextContent("Image Converter");
  expect(screen.getAllByRole("option")[1]).toHaveTextContent("Social Media Resizer");
  press("Enter");
  expect(screen.getByRole("tab", { name: "Image Converter" })).toHaveFocus();
  expect(screen.queryByRole("dialog")).toBeNull();
  await screen.findByText("Quality");
  expect(calls("convert_images")).toHaveLength(0);
});

it("clicking an existing result focuses the single tab, including the active tab", async () => {
  render(<App />);
  click("File Renamer");
  await screen.findByText("Preview rename");
  button("Find a tool").focus();
  click("Find a tool");
  fireEvent.click(screen.getByRole("option", { name: "File Renamer" }));
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  expect(screen.getByRole("tab")).toHaveFocus();
});

it("does not stack search or drops over other dialogs or the drawer", async () => {
  vi.stubGlobal("innerWidth", 800);
  render(<App />);
  click("Menu");
  click(/Licenses/);
  press("k", { ctrlKey: true });
  await drop("one.png");
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(calls("inspect_input")).toHaveLength(0);
  click("Done");
  click("Open navigation");
  press("k", { ctrlKey: true });
  expect(screen.queryByRole("combobox")).toBeNull();
  press("Escape");
  press("k", { ctrlKey: true });
  expect(search()).toHaveFocus();
});

it("blocks entry during update installation", async () => {
  render(<App />);
  vi.mocked(invoke).mockResolvedValueOnce({ available: true, downloadUrl: "mock" });
  click("Menu");
  click(/About/);
  fireEvent.click(await screen.findByText(/Install Update/));
  await waitFor(() => expect(button("Done")).toBeDisabled());
  press("k", { ctrlKey: true });
  await drop("one.png");
  expect(button("Find a tool")).toBeDisabled();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(calls("inspect_input")).toHaveLength(0);
});

it("disposes a late registration and receives only drop events after remount", async () => {
  let resolve!: (unlisten: () => void) => void;
  const dispose = vi.fn();
  onDragDropEvent.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const first = render(<StrictMode><App /></StrictMode>);
  await waitFor(() => expect(onDragDropEvent).toHaveBeenCalledOnce());
  first.unmount();
  render(<StrictMode><App /></StrictMode>);
  await waitFor(() => expect(onDragDropEvent).toHaveBeenCalledTimes(2));
  const [old, live] = onDragDropEvent.mock.calls.map(([handler]) => handler);
  await act(async () => {
    old({ payload: { type: "drop", paths: ["old.png"] } });
    live({ payload: { type: "enter", paths: ["hover.png"] } });
    resolve(dispose);
  });
  expect(dispose).toHaveBeenCalledOnce();
  expect(calls("inspect_input")).toHaveLength(0);
  await act(async () => live({ payload: { type: "drop", paths: ["now.png"] } }));
  expect(screen.getByRole("dialog")).toHaveTextContent("now.png");
  expect(calls("inspect_input")).toHaveLength(1);
});

it("never truncates a multi-file drop or inspects it", async () => {
  render(<App />);
  await drop("one.png", "two.png");
  expect(screen.getByText(/drop a folder/i)).toBeVisible();
  expect(calls("inspect_input")).toHaveLength(0);
  expect(screen.queryByRole("tab")).toBeNull();
});

it("keeps a quit warning in front of a late inspection and resumes the chooser on cancel", async () => {
  render(<App />);
  click("Text");
  click("Text Formatter");
  const editor = await screen.findByPlaceholderText(/Type or paste/);
  fireEvent.change(editor, { target: { value: "unsaved" } });
  let resolve!: (value: unknown) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await drop("test.md");
  const preventDefault = vi.fn();
  act(() => { void onCloseRequested.mock.calls[0][0]({ preventDefault }); });
  await act(async () => resolve({ path: "test.md", kind: "file", hasImages: false }));
  expect(button("Keep editing")).toHaveFocus();
  await act(async () => { click("Keep editing"); });
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(screen.getByRole("dialog")).toHaveTextContent("test.md");
  expect(button("File Renamer")).toHaveFocus();
});

it("offers a retry when a recent file finishes inspection during a quit prompt", async () => {
  localStorage.setItem(storageKey, JSON.stringify({ recent: [{ path: "note.md", tool: "renamer", at: 3 }] }));
  render(<App />);
  click("Text");
  click("Text Formatter");
  fireEvent.change(await screen.findByPlaceholderText(/Type or paste/), { target: { value: "unsaved" } });
  click("Go Home");
  let resolve!: (value: unknown) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  click(/Open note.md/);
  act(() => { void onCloseRequested.mock.calls[0][0]({ preventDefault: vi.fn() }); });
  await act(async () => resolve({ path: "note.md", kind: "file", hasImages: false }));
  expect(button("Keep editing")).toHaveFocus();
  expect(screen.queryByRole("tab", { name: "File Renamer" })).toBeNull();
  await act(async () => { click("Keep editing"); });
  click("Retry");
  expect(await screen.findByDisplayValue("note.md")).toBeVisible();
  expect(calls("inspect_input")).toHaveLength(2);
});

it.each(["File Renamer", "Video Converter", "Video Compressor"])("keeps the previous %s input and history when a chosen file disappears", async name => {
  render(<App />);
  await drop("previous.mp4");
  chooseTool(name);
  expect(await screen.findByDisplayValue("previous.mp4")).toBeVisible();
  // The tool can display the selection before the session persists its history.
  const recent = () => JSON.parse(localStorage.getItem(storageKey)!).recent;
  await waitFor(() => expect(recent()[0]?.path).toBe("previous.mp4"));
  const history = recent();
  await drop("deleted.mp4");
  vi.mocked(invoke).mockRejectedValueOnce(Error("File missing"));
  chooseTool(name);
  expect(await screen.findByRole("alert")).toHaveTextContent(/deleted.mp4.*File missing/);
  click("Dismiss");
  expect(screen.getByDisplayValue("previous.mp4")).toBeVisible();
  expect(recent()).toEqual(history);
});

it.each([
  ["test.txt", "File Renamer", /changed/i],
  ["/photos", "Image Converter", /cannot open/i],
] as const)("rejects a change in kind or compatibility for %s before activating %s", async (path, name, error) => {
  render(<App />);
  await drop(path);
  vi.mocked(invoke).mockResolvedValueOnce({ path, kind: "folder", hasImages: false });
  chooseTool(name);
  expect(await screen.findByRole("alert")).toHaveTextContent(error);
  expect(screen.queryByRole("tab")).toBeNull();
  expect(calls("list_source_files")).toHaveLength(0);
});

it("routes drops over visible and hidden tools through the same chooser, retaining edits", async () => {
  render(<App />);
  click("File Renamer");
  await screen.findByText("Preview rename");
  click("Text");
  click("Text Formatter");
  const editor = await screen.findByPlaceholderText(/Type or paste/);
  fireEvent.change(editor, { target: { value: "draft" } });
  await drop("/docs/readme.md");
  const chooser = screen.getByRole("dialog");
  expect(chooser).toHaveTextContent("readme.md");
  press("k", { ctrlKey: true });
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(within(chooser).getByRole("button", { name: "File Renamer" }));
  expect(await screen.findByDisplayValue("/docs/readme.md")).toBeVisible();
  await drop("notes.csv");
  expect(screen.getByDisplayValue("/docs/readme.md")).toBeVisible();
  press("Escape");
  fireEvent.click(screen.getByRole("tab", { name: "Text Formatter" }));
  expect(editor).toHaveValue("draft");
  click("Close Text Formatter");
  press("k", { ctrlKey: true });
  await drop("test.md");
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(calls("inspect_input").map(([, args]) => args?.path)).toEqual(["/docs/readme.md", "/docs/readme.md", "notes.csv"]);
  expect(calls("execute_rename")).toHaveLength(0);
});

it.each(["File", "Folder"])("inspects a Home %s pick and lists only compatible destinations", async kind => {
  render(<App />);
  click("Browse");
  click(kind);
  const file = kind === "File";
  const path = file ? "C:\\photos\\logo.PNG" : "/photos";
  await screen.findByText(file ? "logo.PNG" : "photos");
  expect(calls(file ? "pick_file" : "pick_folder")).toHaveLength(1);
  expect(invoke).toHaveBeenCalledWith("inspect_input", { path });
  const chooser = within(screen.getByRole("dialog"));
  expect(!!chooser.queryByRole("button", { name: "Image Crop" })).toBe(file);
  expect(chooser.queryByRole("button", { name: "Text Formatter" })).toBeNull();
  expect(screen.queryByRole("tab")).toBeNull();
  fireEvent.click(chooser.getByRole("button", { name: "Image Converter" }));
  expect(await screen.findByDisplayValue(path)).toBeVisible();
  expect(calls("convert_images")).toHaveLength(0);
});

it("handles picker cancellation, inaccessible paths and retry", async () => {
  render(<App />);
  click("Browse");
  vi.mocked(invoke).mockResolvedValueOnce(null);
  await act(async () => { click("File"); });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls("inspect_input")).toHaveLength(0);
  await drop("gone.png");
  expect(screen.getByRole("alert")).toHaveTextContent("File missing");
  press("Escape");
  await drop("here.png");
  expect(screen.getByRole("dialog")).toHaveTextContent("here.png");
});

it("ignores a late inspection after cancellation and excludes the sending tool", async () => {
  function Sender() {
    const choose = useChooseInput();
    return <button onClick={() => void choose(["current.png"], "crop")}>Send</button>;
  }
  render(<SessionProvider><InputProvider><InputChooserProvider><Sender /></InputChooserProvider></InputProvider></SessionProvider>);
  let resolve!: (value: unknown) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  click("Send");
  click("Cancel");
  click("Send");
  await screen.findByText("current.png");
  await act(async () => resolve({ path: "stale.png", kind: "file", hasImages: false }));
  expect(screen.getByRole("dialog")).toHaveTextContent("current.png");
  expect(button("Image Converter")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Image Crop" })).toBeNull();
});

it("rechecks recent paths, reopens directly, and offers to remove a missing item", async () => {
  localStorage.setItem(storageKey, JSON.stringify({ recent: [
    { path: "gone.png", tool: "crop", at: 5 }, { path: "/docs/readme.md", tool: "renamer", at: 3 },
  ] }));
  render(<App />);
  click(/Open readme.md/);
  expect(await screen.findByDisplayValue("/docs/readme.md")).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("inspect_input", { path: "/docs/readme.md" });
  await waitFor(() => expect(JSON.parse(localStorage.getItem(storageKey)!).recent[0].path).toBe("/docs/readme.md"));
  click("Go Home");
  click("View all");
  expect(screen.getByRole("heading", { name: "Recent files" })).toHaveFocus();
  click(/Open gone.png/);
  await screen.findByRole("alert");
  expect(screen.getByRole("dialog")).toHaveTextContent("gone.png");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Remove/ }));
  expect(screen.queryByText("gone.png")).toBeNull();
  expect(screen.getByText("readme.md")).toBeVisible();
  fireEvent.click(screen.getByRole("checkbox", { name: "Remember recent files" }));
  expect(JSON.parse(localStorage.getItem(storageKey)!)).toMatchObject({ recent: [], history: false });
  click("Home");
  click("Explore all tools");
  expect(screen.getByRole("heading", { name: "All tools" })).toHaveFocus();
});
