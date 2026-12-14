import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../App";
import { formatCode } from "../components/format.worker";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

describe("CodeFormatter · Code Formatter", () => {
  it.each([true, false])("preserves literals, comments and significant whitespace (minify %s)", async minify => {
    const sql = await formatCode("/* license */ SELECT    'a  b', 'it''s  me' FROM users -- keep\n WHERE x = 2", "sql", "2", minify);
    expect(sql).toContain("'a  b'");
    expect(sql).toContain("'it''s  me'");
    expect(sql).toContain("/* license */");
    expect(sql).toMatch(/-- keep\r?\n/);
    const html = await formatCode("<!-- license --><div><pre>a  b\n  c</pre><span>x</span> <span>y</span></div>", "html", "4", minify);
    expect(html).toContain("<pre>a  b\n  c</pre>");
    expect(html).toContain("<!-- license -->");
    expect(html).toContain("</span> <span>");
    const css = await formatCode('/*! license */ .a .b { width: calc(100% - 2px); content: "a  b" }', "css", "tab", minify);
    expect(css).toContain("/*! license */");
    expect(css).toContain("calc(100% - 2px)");
    expect(css).toContain(".a .b");
    expect(css).toContain('"a  b"');
    const js = await formatCode('/*! license */ function f(){return\n"hello  there"}', "js", "2", minify);
    expect(js).toContain("/*! license */");
    expect(js).toMatch(/return\s*;\s*"hello {2}there"/);
  });

  it("preserves whitespace-only lines inside tagged templates and styled HTML", async () => {
    const js = "if (x) { let y = tag`foo\n   `; }";
    expect(await formatCode(js, "js", "tab", false)).toContain("tag`foo\n   `");
    const html = '<div style="white-space: pre"><p>foo</p>    <p>bar</p></div>';
    expect(await formatCode(html, "html", "2", true)).toBe(html);
    expect(await formatCode(html, "html", "2", false)).toBe(html);
    const css = ".a { --joiner:   ; color: red; }";
    expect(await formatCode(css, "css", "2", true)).toContain("--joiner:   ;");
  });

  it("refuses oversize pasted input before parsing", async () => {
    await expect(formatCode("é".repeat(524289), "js", "2", false)).rejects.toThrow("1 MiB");
  });

  it.each([true, false])("keeps inline display text boundaries (minify %s)", async minify => {
    for (const gap of [" ", ""]) {
      const inline = '<div><p style="display:inline">A</p>' + gap + '<p style="display:inline">B</p></div>';
      expect(await formatCode(inline, "html", "2", minify)).toBe(inline);
      const styled = '<style>p { display: inline }</style><div><p>A</p>' + gap + '<p>B</p></div>';
      expect(await formatCode(styled, "html", "2", minify)).toBe(styled);
    }
  });

  it.each([true, false])("preserves escaped CSS selector whitespace (minify %s)", async minify => {
    for (const selector of [".x\\ ", ".x\\\t", ".x\\20 "]) {
      const css = await formatCode(selector + "{color:red}", "css", "2", minify);
      expect(css.slice(0, css.indexOf("{"))).toBe(selector + (minify ? "" : " "));
    }
  });

  it("compacts HTML attributes without changing values, text or embedded scripts", async () => {
    const source = '<div    title = "a  b"    id = example   > Hi  there <script>throw 123</script></div>';
    expect(await formatCode(source, "html", "2", true)).toBe(
      '<div title="a  b" id=example> Hi  there <script>throw 123</script></div>',
    );
  });

  it.each([
    ["html", "<main><section>hello</section></main>", "<main>    <section>hello</section>    </main>"],
    ["css", ".button{color:red}", ".button   {    color:   red  }"],
    ["js", "if(a){f()}", "if (a) {   f()    }"],
    ["sql", "SELECT x FROM users", "SELECT    x    FROM    users"],
  ] as const)("honors indentation and compacts %s", async (language, compact, spaced) => {
    expect(await formatCode(compact, language, "tab", false)).toMatch(/\n\t\S/);
    expect(await formatCode(compact, language, "4", false)).toMatch(/\n {4}\S/);
    expect((await formatCode(spaced, language, "2", true)).length).toBeLessThan(spaced.length);
  });

  it.each([
    ["html", "<main></div>"], ["css", ".a { color: red"], ["js", "const = !"], ["sql", "SELECT FROM"],
  ] as const)("rejects invalid or unsupported %s", async (language, text) => {
    await expect(formatCode(text, language, "2", false)).rejects.toThrow();
    await expect(formatCode(text, language, "2", true)).rejects.toThrow();
  });
});

const path = "fixtures/input.sql";
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const input = () => screen.getByRole("textbox", { name: "Original" });
const output = () => screen.getByRole("textbox", { name: "Output" });
const edit = (value: string) => fireEvent.change(input(), { target: { value } });
const workers: TestWorker[] = [];
class TestWorker {
  onmessage?: (event: { data: { output?: string; error?: string } }) => void;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { workers.push(this); }
  finish(data: { output?: string; error?: string }) { act(() => this.onmessage?.({ data })); }
}
async function openTool() {
  render(<App />);
  click("Developer");
  click("Code Formatter");
  await screen.findByRole("textbox", { name: "Original" });
}
beforeEach(() => {
  workers.length = 0;
  vi.stubGlobal("Worker", TestWorker);
  vi.resetAllMocks();
  vi.mocked(invoke).mockImplementation(async cmd => ({
    pick_file: path,
    inspect_input: { path, kind: "file", hasImages: false },
    read_utf8: "SELECT  1",
  })[cmd]);
});
afterEach(() => vi.unstubAllGlobals());

it("opens UTF-8, displays the dialect, compares with the original and guards a failed copy", async () => {
  const writeText = vi.fn().mockRejectedValue(Error("Clipboard denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await openTool();
  click("Open file");
  await waitFor(() => expect(input()).toHaveValue("SELECT  1"));
  expect(screen.getByLabelText("Language")).toHaveValue("sql");
  expect(screen.getByText(/SQLite/)).toBeVisible();
  expect(workers).toHaveLength(0);
  click("Minify");
  expect(workers[0].postMessage).toHaveBeenCalledWith({ text: "SELECT  1", lang: "sql", indent: "2", minify: true });
  workers[0].finish({ output: "SELECT 1" });
  expect(output()).toHaveValue("SELECT 1");
  expect(input()).toHaveValue("SELECT  1");
  click("Copy");
  expect(await screen.findByRole("alert")).toHaveTextContent("Clipboard denied");
  expect(writeText).toHaveBeenCalledWith("SELECT 1");
  click("Close Code Formatter");
  expect(await screen.findByRole("alertdialog")).toBeVisible();
});

it.each(["inspect_input", "read_utf8"])("keeps saved output on cancel and drops stale handoff on %s failure", async failed => {
  await openTool();
  edit("<div>hello</div>");
  click("Format");
  workers[0].finish({ output: "<div>hello</div>" });
  let cancel = true;
  vi.mocked(invoke).mockImplementation(async cmd => {
    if (cmd === failed) throw Error("Could not read file");
    return ({
      pick_file: cancel ? null : path,
      inspect_input: { path, kind: "file", hasImages: false },
      save_file_dialog: "out/formatted.html",
      save_text: "out/formatted (2).html",
    })[cmd];
  });
  click("Save");
  expect(await screen.findByText("Saved: out/formatted (2).html")).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("save_text", { path: "out/formatted.html", content: "<div>hello</div>" });
  await act(async () => { click("Open file"); });
  expect(screen.getByRole("button", { name: "Send to" })).toBeVisible();
  cancel = false;
  click("Open file");
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not read file");
  expect(input()).toHaveValue("<div>hello</div>");
  expect(output()).toHaveValue("<div>hello</div>");
  expect(screen.queryByRole("button", { name: "Send to" })).toBeNull();
});

it("ignores a stale worker, keeps invalid input editable and guards replacement", async () => {
  await openTool();
  edit("previous");
  click("Format");
  edit("<p");
  expect(workers[0].terminate).toHaveBeenCalled();
  workers[0].finish({ output: "stale" });
  expect(output()).toHaveValue("");
  click("Format");
  workers[1].finish({ error: "Invalid HTML" });
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid HTML");
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  edit("<p>hello</p>");
  click("Open file");
  await screen.findByRole("alertdialog");
  click("Keep editing");
  expect(input()).toHaveValue("<p>hello</p>");
});
