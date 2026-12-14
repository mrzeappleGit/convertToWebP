import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../App";
import { compareText, type DiffRequest, type DiffResult } from "../components/diff.worker";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

describe("DiffChecker · Diff Checker", () => {
  it("ignores whitespace only on request, retaining both original lines", () => {
    expect(compareText("a b", "a  b", true).every(r => r.kind === "same")).toBe(true);
    expect(compareText("a b", "a  b", false)[0].kind).toBe("changed");
    const [row] = compareText("\ta b ", "ab", true);
    expect(row.kind).toBe("same");
    expect(row.left[0].text).toBe("\ta b ");
    expect(row.right[0].text).toBe("ab");
  });

  it("aligns repeated lines, blank insertions, deletions and the final newline", () => {
    const rows = compareText("x\r\nx\r\nz\r\ny", "x\n\nx\ny\n", false);
    expect(rows.map(r => [r.kind, r.leftLine, r.rightLine])).toEqual([
      ["same", 1, 1], ["added", null, 2], ["same", 2, 3], ["removed", 3, null], ["same", 4, 4], ["added", null, 5],
    ]);
    expect(compareText("", "a", false)[0].kind).toBe("added");
    expect(compareText("end\n", "end", true).map(r => r.kind)).toEqual(["same", "removed"]);
  });

  it("highlights separate edits without splitting Unicode graphemes", () => {
    const [row] = compareText("👩‍💻 and café", "👩‍🎨 and café", false);
    expect(row.left.filter(s => s.changed).map(s => s.text)).toEqual(["👩‍💻", "é"]);
    expect(row.right.filter(s => s.changed).map(s => s.text)).toEqual(["👩‍🎨", "é"]);
  });

  it("marks a combining accent on a space when ignoring whitespace", () => {
    const [row] = compareText("a \u0301 b", "a \u0300b", true);
    expect(row.left.filter(s => s.changed)).toEqual([{ text: " \u0301", changed: true }]);
    expect(row.right.filter(s => s.changed)).toEqual([{ text: " \u0300", changed: true }]);
    expect(compareText("a \u0301", "a\u0301", true)[0].kind).toBe("changed");
  });

  it("bounds large comparisons while allowing small changes in long drafts", () => {
    expect(() => compareText("x\n".repeat(3000), "y\n".repeat(3000), false)).toThrow(/smaller/i);
    expect(() => compareText("é".repeat(524289), "", false)).toThrow(/1 MiB/);
    expect(() => compareText("\n".repeat(5000), "", false)).toThrow(/5,000 lines/);
    const tail = "\nx".repeat(3000);
    expect(compareText("first" + tail, "second" + tail, false).filter(r => r.kind !== "same")).toHaveLength(1);
  });

  it("falls back to highlighting whole lines when ignored gaps would create too many spans", () => {
    const line = "a ".repeat(2000);
    const rows = compareText(Array(7).fill(line).join("\n"), Array(7).fill("b").join("\n"), true);
    expect(rows.at(-1)?.left).toEqual([{ text: line, changed: true }]);
  });
});

const workers: TestWorker[] = [];
class TestWorker {
  onmessage?: (event: { data: DiffResult }) => void;
  postMessage = vi.fn<(request: DiffRequest) => void>();
  terminate = vi.fn();
  constructor() { workers.push(this); }
  finish() {
    const { left, right, ignoreSpace } = this.postMessage.mock.calls[0][0];
    act(() => this.onmessage?.({ data: { rows: compareText(left, right, ignoreSpace) } }));
  }
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const field = (side: string) => screen.getByRole("textbox", { name: side + " text" });
const edit = (side: string, value: string) => fireEvent.change(field(side), { target: { value } });

beforeEach(() => {
  workers.length = 0;
  vi.stubGlobal("Worker", TestWorker);
  vi.resetAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

async function openTool() {
  render(<App />);
  click("Developer");
  click("Diff Checker");
  await screen.findByRole("textbox", { name: "Left text" });
}

it("compares explicitly, navigates aligned changes and invalidates stale replies on edit or swap", async () => {
  await openTool();
  edit("Left", "a b\nhello\nx");
  edit("Right", "a  b\nhello\ny\n");
  click("Compare");
  fireEvent.click(screen.getByLabelText("Ignore whitespace"));
  expect(workers[0].terminate).toHaveBeenCalled();
  click("Compare");
  workers[1].finish();
  workers[0].finish();
  expect(screen.getByText("1 changed · 1 added · 0 removed")).toBeVisible();
  expect(screen.getByText("x", { selector: "mark" })).toBeVisible();
  click("Next change");
  expect(screen.getByText("2 of 2")).toBeVisible();
  click("Previous change");
  expect(screen.getByText("1 of 2")).toBeVisible();
  click("Swap sides");
  expect(field("Left")).toHaveValue("a  b\nhello\ny\n");
  expect(field("Right")).toHaveValue("a b\nhello\nx");
  click("Compare");
  edit("Right", "new");
  workers[2].finish();
  expect(screen.queryByText(/added ·/)).toBeNull();
  expect(field("Right")).toHaveValue("new");
});

it.each(["inspect_input", "read_utf8"])("keeps both files and comparison on canceled second picker and failed %s", async failed => {
  let path: string | null = "a.txt";
  let fail = false;
  vi.mocked(invoke).mockImplementation(async cmd => {
    if (fail && cmd === failed) throw Error("Cannot load");
    return ({
      pick_file: path,
      inspect_input: { path, kind: "file", hasImages: false },
      read_utf8: path === "a.txt" ? "first" : "second",
      save_file_dialog: "b.md",
      save_text: "b (2).md",
    })[cmd];
  });
  await openTool();
  click("Open left");
  await waitFor(() => expect(field("Left")).toHaveValue("first"));
  path = "b.md";
  click("Open right");
  await waitFor(() => expect(field("Right")).toHaveValue("second"));
  expect(workers).toHaveLength(0);
  click("Compare");
  workers[0].finish();
  click("Save right copy");
  expect(await screen.findByText("Saved: b (2).md")).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("save_text", { path: "b.md", content: "second" });
  path = null;
  await act(async () => { click("Open right"); });
  expect(screen.getByText("Saved: b (2).md")).toBeVisible();
  path = "broken.csv";
  fail = true;
  click("Open right");
  expect(await screen.findByRole("alert")).toHaveTextContent("Cannot load");
  expect(screen.queryByText("Saved: b (2).md")).toBeNull();
  expect(field("Left")).toHaveValue("first");
  expect(field("Right")).toHaveValue("second");
  expect(screen.getByText("1 changed · 0 added · 0 removed")).toBeVisible();
});

it.each([["Left", "Right"], ["Right", "Left"]])("only asks to discard the pasted %s side when replacing it", async (dirty, clean) => {
  vi.mocked(invoke).mockImplementation(async cmd => ({
    pick_file: "next.txt", inspect_input: { path: "next.txt", kind: "file", hasImages: false }, read_utf8: "opened",
  })[cmd]);
  await openTool();
  edit(dirty, "paste");
  await act(async () => { click("Open " + clean.toLowerCase()); });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(field(clean)).toHaveValue("opened");
  expect(field(dirty)).toHaveValue("paste");
  click("Open " + dirty.toLowerCase());
  await screen.findByRole("alertdialog");
  click("Keep editing");
  expect(field(dirty)).toHaveValue("paste");
  click("Close Diff Checker");
  expect(await screen.findByRole("alertdialog")).toHaveTextContent("Diff Checker");
});

it("protects each unsaved draft separately and never stores pasted text in history", async () => {
  vi.mocked(invoke).mockImplementation(async cmd => ({
    pick_file: "next.txt",
    inspect_input: { path: "next.txt", kind: "file", hasImages: false },
    save_file_dialog: "out.txt", save_text: "out.txt",
  })[cmd]);
  await openTool();
  edit("Left", "private left");
  edit("Right", "private right");
  click("Save left copy");
  await screen.findByText("Saved: out.txt");
  click("Open right");
  await screen.findByRole("alertdialog");
  click("Keep editing");
  expect(field("Right")).toHaveValue("private right");
  expect(localStorage.getItem("cipherloom.workspace.v1") ?? "").not.toContain("private");
  click("Close Diff Checker");
  expect(await screen.findByRole("alertdialog")).toBeVisible();
});

it("retains both editable drafts after a comparison error", async () => {
  await openTool();
  edit("Left", "original");
  edit("Right", "large input");
  click("Compare");
  act(() => workers[0].onmessage?.({ data: { error: "Try smaller sections." } }));
  expect(screen.getByRole("alert")).toHaveTextContent("Try smaller sections.");
  expect(field("Left")).toHaveValue("original");
  expect(field("Right")).toHaveValue("large input");
  edit("Right", "smaller");
  expect(screen.getByRole("button", { name: "Compare" })).toBeEnabled();
});
