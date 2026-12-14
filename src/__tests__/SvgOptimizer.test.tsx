import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../App";
import { invoke } from "../invoke";
import { optimizeSvg, processSvgRequest, type SvgRequest } from "../components/svgOptimize.worker";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

const xml = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">\n' +
  '  <title>Café &amp; tea</title><metadata>Author</metadata>\n' +
  '  <defs><linearGradient id="paint"><stop stop-color="red"/></linearGradient></defs>\n' +
  '  <path id="shape" fill="url(#paint)" d="M1.23456 0 L32 20 H0 Z"/><use href="#shape"/>\n</svg>';
const options = { precision: 2, removeMetadata: true };

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe("SvgOptimizer · SVG Optimizer", () => {
  it("keeps viewBox, referenced IDs and text, rounds coordinates and measures UTF-8 savings", async () => {
    const result = await optimizeSvg(xml, options);
    expect(result.svg).toContain("url(#paint)");
    for (const value of ['viewBox="0 0 32 32"', 'id="paint"', 'id="shape"', 'href="#shape"', "Café &amp; tea", "M1.23"]) {
      expect(result.svg).toContain(value);
    }
    expect(result.svg).not.toContain("Author");
    expect(result.beforeBytes).toEqual(new TextEncoder().encode(xml).length);
    expect(result.afterBytes).toEqual(new TextEncoder().encode(result.svg).length);
    expect(result.afterBytes).toBeLessThan(result.beforeBytes);
    const kept = await optimizeSvg(xml, { precision: 4, removeMetadata: false });
    expect(kept.svg).toContain("<metadata>Author</metadata>");
    expect(kept.svg).toContain("M1.2346");
  });

  it("preserves xlink, inline paint, text spaces and path boundaries", async () => {
    const source = '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><text>a<tspan>b</tspan> <tspan> c</tspan></text>' +
      '<path id="p" style="fill:url(#paint);stroke:#fff" d="M.234.456L2.3-.004Z"/><use xlink:href="#p"/></svg>';
    const { svg } = await optimizeSvg(source, options);
    expect(svg).toContain('xlink:href="#p"');
    expect(svg).toContain("fill:url(#paint)");
    expect(svg).toContain("</tspan> <tspan> c");
    expect(svg).toContain("M0.23 0.46L2.3-0Z");
  });

  it.each([
    '<svg aria-describedby="info"><metadata id="info">Description</metadata></svg>',
    '<svg aria-labelledby="title info"><title id="title">Name</title><metadata id="info"/></svg>',
    '<svg><metadata><g id="info"/></metadata><use href="#info"/></svg>',
    '<svg><path style="fill:url( &quot;#info&quot; )"/><metadata id="info"/></svg>',
    '<svg><metadata id="info"/><path fill="url(&#9;#info )"/></svg>',
  ])("refuses to remove referenced metadata in %s", async source => {
    await expect(optimizeSvg(source, options)).rejects.toThrow(/referenced metadata/i);
    const kept = await optimizeSvg(source, { ...options, removeMetadata: false });
    expect(kept.svg).toContain('id="info"');
  });

  it("removes unreferenced metadata even if it has an ID", async () => {
    const { svg } = await optimizeSvg('<svg><metadata id="info">Notes</metadata></svg>', options);
    expect(svg).not.toContain("info");
  });

  it.each([
    '<path fill="url(&#160;#paint)"/>', '<path style="fill:url(&#xA0;#paint)"/>',
    '<g><script>alert(1)</script></g>', '<metadata><script/></metadata>', '<rect onload="go()"/>',
    '<svg><foreignObject/></svg>', '<image href="data:image/svg+xml,hidden"/>',
    '<style>@import "https://bad";</style>', '<path style="fill:url(//bad)"/>',
    '<path fill="u&#114;l(https://bad)"/>', '<path stroke="u\\72l(//bad)"/>',
    '<path style="fill:url(#p);background:url(https://bad)"/>', '<path fill="url(#p) url(//bad)"/>',
    '<a href="javascript:alert(1)"/>', '<use href="file:///bad"/>', '<use href="//bad#icon"/>',
    '<use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="https://bad"/>',
    '<g xml:base="https://bad"><use href="#p"/></g>', '<g xmlns="http://bad"/>',
    '<animate attributeName="href" to="https://bad"/>', '<g></svg>', '<g>&unknown;</g>',
  ])("blocks %s before preview or network use", async body => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(optimizeSvg("<svg>" + body + "</svg>", options)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    '<!DOCTYPE svg [<!ENTITY a SYSTEM "https://bad">]><svg>&a;</svg>',
    '<?xml-stylesheet type="text/css" href="//bad"?><svg/>',
    '<html/>', '<svg/><svg/>', '<svg xmlns="http://bad"/>',
  ])("refuses unverified documents %s", async source => {
    await expect(optimizeSvg(source, options)).rejects.toThrow();
  });

  it("bounds input and validates options", async () => {
    await expect(optimizeSvg("<svg>" + "é".repeat(524288) + "</svg>", options)).rejects.toThrow("1 MiB");
    await expect(optimizeSvg(xml, { ...options, precision: -1 })).rejects.toThrow(/precision/i);
  });
});

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const path = "input.svg";
const jobs: SvgRequest[] = [];
class TestWorker {
  onmessage?: (event: { data: unknown }) => void;
  terminate = vi.fn();
  async postMessage(request: SvgRequest) {
    jobs.push(request);
    this.onmessage?.({ data: await processSvgRequest(request) });
  }
}

async function openTool() {
  jobs.length = 0;
  vi.stubGlobal("Worker", TestWorker);
  render(<App />);
  click("Design");
  click("SVG Optimizer");
  await screen.findByRole("heading", { name: "SVG Optimizer" });
}

function mockFile(fail = "", content = xml) {
  vi.mocked(invoke).mockImplementation(async cmd => {
    if (cmd === fail) throw Error("Cannot read");
    return ({
      pick_file: fail === "cancel" ? null : path,
      inspect_input: { path, kind: "file", hasImages: false },
      read_utf8: content, save_file_dialog: "out.svg", save_text: "out (2).svg",
    })[cmd];
  });
}

it("validates on load, optimizes only on request, uses isolated images and copies verified markup", async () => {
  const writeText = vi.fn();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  mockFile();
  await openTool();
  click("Open SVG");
  expect(await screen.findByRole("img", { name: "Original SVG" })).toBeVisible();
  expect(jobs).toEqual([{ xml }]);
  expect(screen.queryByRole("img", { name: "Optimized SVG" })).toBeNull();
  expect(document.querySelector("#paint")).toBeNull();
  fireEvent.change(screen.getByLabelText("Precision"), { target: { value: "2" } });
  fireEvent.click(screen.getByLabelText("Remove metadata"));
  click("Optimize");
  const preview = await screen.findByRole("img", { name: "Optimized SVG" });
  expect(preview.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
  expect(await screen.findByText(/bytes saved/)).toBeVisible();
  click("Copy markup");
  const result = await optimizeSvg(xml, options);
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(result.svg));
  fireEvent.change(screen.getByLabelText("Precision"), { target: { value: "4" } });
  expect(screen.getByRole("button", { name: "Save SVG" })).toBeDisabled();
  expect(screen.queryByRole("img", { name: "Optimized SVG" })).toBeNull();
});

it.each(["inspect_input", "read_utf8", "unsafe"])("keeps current work on cancel and clears stale handoff after %s", async failure => {
  mockFile();
  await openTool();
  click("Open SVG");
  await screen.findByRole("img", { name: "Original SVG" });
  click("Optimize");
  const preview = await screen.findByRole("img", { name: "Optimized SVG" });
  click("Save SVG");
  expect(await screen.findByText("Saved: out (2).svg")).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("save_text", { path: "out.svg", content: expect.stringContaining("url(#paint)") });
  mockFile("cancel");
  await act(async () => { click("Open SVG"); });
  expect(screen.getByRole("button", { name: "Send to" })).toBeVisible();
  mockFile(failure, "<svg><script/></svg>");
  click("Open SVG");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Cannot read|script/);
  expect(preview).toBeVisible();
  expect(screen.queryByRole("button", { name: "Send to" })).toBeNull();
  click("Close SVG Optimizer");
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("refuses a hostile first file before any preview and guards unsaved output", async () => {
  mockFile("", "<svg><use href='https://bad'/></svg>");
  await openTool();
  click("Open SVG");
  expect(await screen.findByRole("alert")).toHaveTextContent(/local/i);
  expect(screen.queryByRole("img", { name: "Original SVG" })).toBeNull();
  mockFile();
  click("Open SVG");
  await screen.findByRole("img", { name: "Original SVG" });
  click("Optimize");
  await screen.findByRole("img", { name: "Optimized SVG" });
  click("Open SVG");
  expect(await screen.findByRole("alertdialog")).toBeVisible();
  click("Keep editing");
  expect(screen.getByRole("button", { name: "Save SVG" })).toBeEnabled();
});
