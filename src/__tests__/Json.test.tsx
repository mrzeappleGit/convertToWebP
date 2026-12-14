import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../App";
import { checkJson, formatJson } from "../components/jsonFormat";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const edit = (value: string) => fireEvent.change(screen.getByRole("textbox", { name: "JSON input" }), {
  target: { value },
});
const output = () => screen.getByRole("textbox", { name: "Formatted JSON" });
const path = "C:/files/input.json";

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(invoke).mockImplementation(async cmd => ({
    pick_file: path,
    inspect_input: { path, kind: "file", hasImages: false },
    read_json: '{"opened":true}',
    save_file_dialog: null,
  })[cmd]);
});
afterEach(() => vi.unstubAllGlobals());

async function openFormatter() {
  render(<App />);
  click("Developer");
  click("JSON Formatter");
  return screen.findByRole("textbox", { name: "JSON input" });
}

it("preserves duplicate keys, number precision, spelling and key order", () => {
  expect(formatJson('{"n":9007199254740993, "n":1e2}', '')).toBe('{"n":9007199254740993,"n":1e2}');
  expect(formatJson('{"2": -0, "1": 10E-3}', '')).toBe('{"2":-0,"1":10E-3}');
});

it("preserves escapes and formats arrays and objects with tabs", () => {
  const input = String.raw`{"s":"A \"quote\" \\ \t \u0042", "items":[null,{}]}`;
  expect(formatJson(input, "\t")).toBe([
    "{",
    '\t"s": ' + String.raw`"A \"quote\" \\ \t \u0042",`,
    '\t"items": [',
    "\t\tnull,",
    "\t\t{}",
    "\t]",
    "}",
  ].join("\n"));
});

it("keeps malformed and unfinished JSON editable with a live location and disabled output actions", async () => {
  const input = await openFormatter();
  edit('{\n  "a": }');
  expect(screen.getByRole("alert")).toHaveTextContent(/line 2, column 8/i);
  expect(output()).toHaveValue("");
  expect(screen.getByRole("button", { name: "Copy JSON" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save JSON" })).toBeDisabled();
  edit('{"a":');
  expect(input).toHaveValue('{"a":');
  expect(screen.getByRole("alert")).toHaveTextContent(/line 1, column 6/i);
  edit('{"a": 2}');
  expect(output()).toHaveValue('{\n  "a": 2\n}');
});

it("bounds indentation growth for deeply nested drafts and still allows minification", () => {
  const nested = "[".repeat(1200) + "0" + "]".repeat(1200);
  expect(formatJson(nested, "    ").replace(/\s/g, "")).toBe(nested);
  const input = "[".repeat(2400) + "0" + "]".repeat(2400);
  expect(checkJson(input, "    ")).toEqual({
    error: "This draft needs too much indentation. Choose Minify to format it.",
    syntaxError: false,
  });
  expect(formatJson(input, "")).toBe(input);
});

it("guards a local file replacement and only records successful loads", async () => {
  const input = await openFormatter();
  edit('{"draft":');
  click("Open JSON");
  await screen.findByRole("alertdialog");
  click("Keep editing");
  expect(input).toHaveValue('{"draft":');
  expect(invoke).not.toHaveBeenCalledWith("read_json", { path });
  click("Open JSON");
  await screen.findByRole("alertdialog");
  click(/Discard/);
  await waitFor(() => expect(input).toHaveValue('{"opened":true}'));
  click("Go Home");
  expect(await screen.findByRole("button", { name: "Open input.json in JSON Formatter" })).toBeVisible();
});

it("keeps edits guarded after a canceled save", async () => {
  const input = await openFormatter();
  edit('{"draft":1}');
  click("Save JSON");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save JSON" })).toBeEnabled());
  expect(invoke).toHaveBeenCalledWith("save_file_dialog", expect.objectContaining({ defaultName: "formatted.json" }));
  expect(invoke).not.toHaveBeenCalledWith("save_text", expect.anything());
  click("Close JSON Formatter");
  await screen.findByRole("alertdialog");
  click("Keep editing");
  expect(input).toHaveValue('{"draft":1}');
});

it.each(["inspect_input", "read_json"])("preserves saves on picker cancel and clears them when %s fails", async failedCommand => {
  const input = await openFormatter();
  edit('{"draft":1}');
  let cancel = true;
  vi.mocked(invoke).mockImplementation(async cmd => {
    if (cmd === failedCommand) throw Error("Could not read file");
    return ({
      pick_file: cancel ? null : path,
      inspect_input: { path, kind: "file", hasImages: false },
      save_file_dialog: "out/formatted.json",
      save_text: "out/formatted (2).json",
    })[cmd];
  });
  click("Save JSON");
  expect(await screen.findByText("Saved: out/formatted (2).json")).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("save_text", {
    path: "out/formatted.json", content: '{\n  "draft": 1\n}',
  });
  await act(async () => { click("Open JSON"); });
  expect(screen.getByRole("button", { name: "Send to" })).toBeVisible();
  cancel = false;
  click("Open JSON");
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not read file");
  expect(input).toHaveValue('{"draft":1}');
  expect(output()).toHaveValue('{\n  "draft": 1\n}');
  expect(screen.queryByRole("button", { name: "Send to" })).toBeNull();
});

it("keeps a newer edit dirty when an older clipboard write finishes", async () => {
  let copied!: () => void;
  const writeText = vi.fn(() => new Promise<void>(resolve => { copied = resolve; }));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await openFormatter();
  edit('{"old":1}');
  click("Copy JSON");
  edit('{"new":2}');
  await act(async () => copied());
  expect(writeText).toHaveBeenCalledWith('{\n  "old": 1\n}');
  expect(screen.queryByText("Copied JSON")).toBeNull();
  click("Close JSON Formatter");
  expect(await screen.findByRole("alertdialog")).toBeVisible();
});

it("discards superseded worker responses and reports a worker failure", async () => {
  const workers: FakeWorker[] = [];
  class FakeWorker {
    onmessage?: (event: { data: { output: string } }) => void;
    onerror?: () => void;
    postMessage = vi.fn();
    terminate = vi.fn();
    constructor() { workers.push(this); }
  }
  vi.stubGlobal("Worker", FakeWorker);
  const input = await openFormatter();
  const first = '"' + "a".repeat(64 * 1024) + '"';
  const second = "[".repeat(1200) + "0" + "]".repeat(1200);
  edit(first);
  expect(workers[0].postMessage).toHaveBeenCalledWith({ input: first, indent: "  " });
  edit(second);
  expect(workers[0].terminate).toHaveBeenCalled();
  expect(workers[1].postMessage).toHaveBeenCalledWith({ input: second, indent: "  " });
  act(() => workers[0].onmessage?.({ data: { output: first } }));
  expect(output()).toHaveValue("");
  act(() => workers[1].onerror?.());
  expect(screen.getByRole("alert")).toHaveTextContent("Could not format this JSON draft");
  expect(input).toHaveValue(second);
  expect(input).toHaveAttribute("aria-invalid", "false");
  expect(screen.getByRole("button", { name: "Save JSON" })).toBeDisabled();
});
