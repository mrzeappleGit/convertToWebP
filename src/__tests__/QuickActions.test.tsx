import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { invoke } from "../invoke";
import { createNode } from "../automation/actions";
import { linear } from "../automation/graph";
import { runWorkflow } from "../automation/runner";
import { queueSources } from "./queueFixture";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("../automation/runner", async importOriginal => ({
  ...await importOriginal<typeof import("../automation/runner")>(), runWorkflow: vi.fn(() => []),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onCloseRequested: async () => vi.fn() }) }));
const listeners = new Map<string, () => void>();
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, fn: (e: object) => void) => {
  listeners.set(name, () => fn({}));
  return () => listeners.delete(name);
} }));
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name, { selector: "input" }), { target: { value } });
const press = (key: string, mods = {}) => fireEvent.keyDown(document.activeElement!, { key, ...mods });
const search = () => screen.getByRole("combobox", { name: "Find a tool" });
const storage = "cipherloom.quickActions.shortcut";
const bindings = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "set_shortcut").map(([, a]) => a?.binding);
const find = async (name: string) => {
  press("k", { ctrlKey: true });
  change("Find a tool", name);
  return within(screen.getByRole("listbox")).findByRole("option", { name });
};
const path = "C:\\Photo.png", folder = "C:\\Out", target = folder + "\\Photo.webp";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("navigator", { platform: "Win32" });
  vi.stubGlobal("isTauri", true);
  const graph = linear([createNode("input"), createNode("convert"), createNode("export", { folder })]);
  const workflow = { id: graph.id, version: 1, value: { name: "Sunset web", graph } };
  const preset = { id: graph.id, version: 1, value: { name: "Sunset case", tool: "text", options: { mode: "UPPERCASE" } } };
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "list_records") return args?.kind === "presets" ? [preset] : args?.kind === "workflows" ? [workflow] : [];
    if (cmd === "set_shortcut" && args?.binding === "Ctrl+Shift+Q") throw Error("Shortcut already in use.");
    if (cmd === "workflow_files") return [path];
    if (cmd === "queue_sources") return queueSources(args);
    if (cmd === "workflow_targets") return [{ target, root: folder, number: 1 }];
  });
});
afterEach(() => { vi.unstubAllGlobals(); listeners.clear(); });

describe("Quick Actions", () => {
  it("loads saved groups on demand, navigates by keyboard and previews the staged workflow before Run", async () => {
    render(<App />);
    expect(invoke).not.toHaveBeenCalledWith("list_records", { kind: "workflows" });
    expect(invoke).not.toHaveBeenCalledWith("list_records", { kind: "presets" });
    press("k", { ctrlKey: true });
    expect(search()).toHaveFocus();
    change("Find a tool", "Sunset");
    await screen.findByRole("group", { name: "Workflows" });
    expect(screen.getByRole("group", { name: "Presets" })).toHaveTextContent("Sunset case");
    const selected = () => screen.getByRole("option", { selected: true });
    const firstId = selected().id;
    press("ArrowDown");
    expect(selected()).toHaveTextContent("Sunset web");
    expect(firstId).not.toBe(selected().id);
    expect(search()).toHaveAttribute("aria-activedescendant", selected().id);
    press("Enter");
    expect(await screen.findByLabelText("Workflow name")).toHaveValue("Sunset web");
    expect(screen.getByLabelText("Destination folder")).toHaveValue(folder);
    expect(button("Preview run")).toBeDisabled();
    expect(runWorkflow).not.toHaveBeenCalled();
    await waitFor(() => expect(button("Choose files")).toBeEnabled());
    click("Choose files");
    await screen.findByText(path);
    click("Preview run");
    expect(await screen.findByText(target)).toBeVisible();
    expect(runWorkflow).not.toHaveBeenCalled();
    click("Run");
    expect(runWorkflow).toHaveBeenCalledOnce();
  });

  it("retains dirty workflow edits on refusal, then replaces them on confirmation", async () => {
    render(<App />);
    click("Workflow Builder");
    await waitFor(() => expect(screen.getByLabelText("Workflow name")).toBeEnabled());
    change("Workflow name", "Draft");
    fireEvent.click(await find("Sunset web"));
    click("Keep editing");
    expect(screen.getByLabelText("Workflow name")).toHaveValue("Draft");
    fireEvent.click(await find("Sunset web"));
    click("Discard and replace");
    await waitFor(() => expect(screen.getByLabelText("Workflow name")).toHaveValue("Sunset web"));
    expect(runWorkflow).not.toHaveBeenCalled();
  });

  it("stages a preset in its tool and guards application without losing pasted input", async () => {
    render(<App />);
    fireEvent.click(await find("Sunset case"));
    const editor = await screen.findByPlaceholderText(/Type or paste/);
    fireEvent.change(editor, { target: { value: "Small words" } });
    click("Apply Sunset case");
    click("Keep editing");
    expect(screen.getByText("small-words")).toBeVisible();
    await waitFor(() => expect(button("Apply Sunset case")).toBeEnabled());
    click("Apply Sunset case");
    click("Discard and replace");
    expect(await screen.findByText("SMALL WORDS")).toBeVisible();
    expect(editor).toHaveValue("Small words");
    expect(screen.queryByText("Apply Sunset case")).toBeNull();
    expect(runWorkflow).not.toHaveBeenCalled();
  });

  it("opts in, preserves an active binding on conflict, restores on launch and disables", async () => {
    const app = render(<App />);
    expect(bindings()).toEqual([]);
    click("Find a tool");
    click("Global shortcut");
    expect(screen.getByText(/Y and Z are reserved for undo and redo/)).toBeVisible();
    click("Enable");
    await screen.findByText("Disable");
    expect(localStorage.getItem(storage)).toBe("Ctrl+Alt+K");
    change("Shortcut binding", "Ctrl+Shift+Q");
    click("Update");
    expect(await screen.findByRole("alert")).toHaveTextContent("already in use");
    expect(localStorage.getItem(storage)).toBe("Ctrl+Alt+K");
    expect(bindings()).toEqual(["Ctrl+Alt+K", "Ctrl+Shift+Q"]);
    app.unmount();
    render(<StrictMode><App /></StrictMode>);
    await waitFor(() => expect(bindings()).toEqual(["Ctrl+Alt+K", "Ctrl+Shift+Q", "Ctrl+Alt+K"]));
    await waitFor(() => expect(listeners.has("quick-actions")).toBe(true));
    act(() => listeners.get("quick-actions")!());
    expect(search()).toHaveFocus();
    click("Global shortcut");
    click("Disable");
    await waitFor(() => expect(localStorage.getItem(storage)).toBeNull());
    expect(bindings().at(-1)).toBeNull();
    press("Escape");
    press("Escape");
    press("k", { ctrlKey: true });
    expect(search()).toHaveFocus();
  });

  it("leaves Cmd+K and focus restoration intact when the system shortcut is unsupported", async () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    render(<App />);
    const trigger = button("Find a tool");
    trigger.focus();
    press("k", { metaKey: true });
    expect(search()).toHaveFocus();
    button("Global shortcut").focus();
    click("Global shortcut");
    expect(screen.getByText(/only available.*Windows/i)).toBeVisible();
    expect(bindings()).toEqual([]);
    press("Escape");
    expect(button("Global shortcut")).toHaveFocus();
    press("Escape");
    expect(trigger).toHaveFocus();
  });

  it("reports a startup conflict, keeps local search usable and honors a modal already open", async () => {
    localStorage.setItem(storage, "Ctrl+Shift+Q");
    render(<App />);
    await waitFor(() => expect(bindings()).toEqual(["Ctrl+Shift+Q"]));
    press("k", { ctrlKey: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("already in use");
    expect(search()).toHaveFocus();
    click("Global shortcut");
    expect(screen.getByLabelText("Shortcut binding")).toHaveValue("Ctrl+Shift+Q");
    expect(screen.getByText("Off")).toBeVisible();
    act(() => listeners.get("quick-actions")!());
    expect(screen.getByLabelText("Shortcut binding")).toHaveFocus();
    click("Disable");
    await waitFor(() => expect(localStorage.getItem(storage)).toBeNull());
    click("Done");
    await screen.findByRole("group", { name: "Workflows" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("clears an unapplied preset on tab close and preserves it across ordinary navigation", async () => {
    render(<App />);
    fireEvent.click(await find("Sunset case"));
    await screen.findByText("Apply Sunset case");
    click("Go Home");
    fireEvent.click(screen.getByRole("tab", { name: "Text Formatter" }));
    expect(button("Apply Sunset case")).toBeVisible();
    click("Close Text Formatter");
    click("Text");
    click("Text Formatter");
    await screen.findByPlaceholderText(/Type or paste/);
    expect(screen.queryByText("Apply Sunset case")).toBeNull();
  });
});
