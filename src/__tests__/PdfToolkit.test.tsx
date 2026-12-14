import { queueSources } from "./queueFixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import App from "../App";
import { invoke } from "../invoke";
import { processPdf, writePdf } from "../components/pdfEdit.worker";
import { splitPages } from "../components/pdfSelection";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    promise: Promise.resolve({
      getPage: async () => ({
        rotate: 0, getViewport: () => ({ width: 200, height: 200 }),
        render: () => ({ promise: Promise.resolve() }),
      }),
    }),
    destroy: async () => {},
  }),
}));
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const first = { source: 0, page: 0, turns: 0 };

async function fixture(labels: string) {
  const pdf = await PDFDocument.create();
  for (const label of labels) {
    const page = pdf.addPage();
    page.drawText(label);
    page.drawRectangle({ x: 20, y: 20, width: 50, height: 50 });
    if (label === "B") page.setRotation(degrees(90));
  }
  return pdf;
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("PdfToolkit · PDF Toolkit", () => {
  it("merges and splits with independent repeated-page rotations, text and vector paths", async () => {
    const a = await (await fixture("A")).save();
    const b = await (await fixture("B")).save();
    const second = { ...first, source: 1 };
    const [merged, split] = await writePdf([a, b], [[second, first, { ...second, turns: 1 }], [first]], false);
    expect((await PDFDocument.load(split)).getPageCount()).toBe(1);
    const pdfjs = await vi.importActual<typeof import("pdfjs-dist")>("pdfjs-dist");
    const task = pdfjs.getDocument({ data: merged, isEvalSupported: false, verbosity: 0 });
    const result = await task.promise;
    try {
      expect(result.numPages).toBe(3);
      const extractedText = [], rotations = [];
      for (let i = 1; i <= result.numPages; i++) {
        const page = await result.getPage(i);
        const text = await page.getTextContent();
        extractedText.push(text.items.map(item => "str" in item ? item.str : "").join(""));
        rotations.push(page.rotate);
        expect((await page.getOperatorList()).fnArray).toContain(pdfjs.OPS.constructPath);
      }
      expect(extractedText).toEqual(["B", "A", "B"]);
      expect(rotations).toEqual([90, 0, 180]);
    } finally { await task.destroy(); }
  });

  it("removes excluded link targets and remaps included ones without hidden page objects", async () => {
    const pdf = await fixture("AB");
    const [a, b] = pdf.getPages();
    const link = { Type: "Annot", Subtype: "Link", P: a.ref, Rect: [0, 0, 25, 25] };
    a.node.set(PDFName.Annots, pdf.context.obj([
      { ...link, Dest: [b.ref, "Fit"] },
      { ...link, A: { S: "GoTo", D: [b.ref, "Fit"] } },
    ]));
    const groups = [[first], [{ ...first, page: 1 }, first, { ...first, turns: 1 }]];
    const outputs = await writePdf([await pdf.save()], groups, false);
    for (const [index, bytes] of outputs.entries()) {
      const doc = await PDFDocument.load(bytes);
      const pageRefs = doc.context.enumerateIndirectObjects()
        .filter(([, object]) => object instanceof PDFDict && object.lookup(PDFName.Type) === PDFName.Page)
        .map(([ref]) => ref);
      expect(pageRefs).toHaveLength(groups[index].length);
      expect(new Set(pageRefs)).toEqual(new Set(doc.getPages().map(page => page.ref)));
      const links = doc.getPage(index).node.Annots()!;
      const dest = links.lookup(0, PDFDict).lookupMaybe(PDFName.of("Dest"), PDFArray);
      const action = links.lookup(1, PDFDict).lookupMaybe(PDFName.of("A"), PDFDict);
      if (!index) {
        expect(dest).toBeUndefined();
        expect(action).toBeUndefined();
      } else {
        expect(dest!.get(0)).toBe(doc.getPage(0).ref);
        expect(action!.lookup(PDFName.of("D"), PDFArray).get(0)).toBe(doc.getPage(0).ref);
      }
    }
    a.node.set(PDFName.of("UnusualReference"), b.ref);
    await expect(writePdf([await pdf.save()], [[first]], false)).rejects.toThrow(/omitted page/i);
  });

  it("blocks partial exports that would copy an image only drawn on the omitted page", async () => {
    const pdf = await fixture("ABC");
    const [a, b] = pdf.getPages();
    const image = pdf.context.register(pdf.context.stream(new Uint8Array([47, 98, 233]), {
      Type: "XObject", Subtype: "Image", ColorSpace: "DeviceRGB", BitsPerComponent: 8, Width: 1, Height: 1,
    }));
    const shared = pdf.context.register(pdf.context.obj({ OnlyOnB: image }));
    for (const page of [a, b]) page.node.Resources()!.set(PDFName.of("XObject"), shared);
    b.node.addContentStream(pdf.context.register(pdf.context.stream("q /OnlyOnB Do Q")));
    const inputs = [await pdf.save()];
    const second = { ...first, page: 1 };
    await expect(writePdf(inputs, [[first]], false)).rejects.toThrow(/shared|share.*resource/i);
    await expect(writePdf(inputs, [[first, second], [first]], true)).rejects.toThrow(/shared|share.*resource/i);
    const [both, separate] = await writePdf(inputs, [[first, second], [{ ...first, page: 2 }]], false);
    for (const [bytes, count] of [[both, 1], [separate, 0]] as const) {
      const copy = await PDFDocument.load(bytes);
      expect(copy.context.enumerateIndirectObjects().filter(([, object]) =>
        object instanceof PDFRawStream && object.dict.lookup(PDFName.of("Subtype")) === PDFName.of("Image"),
      )).toHaveLength(count);
    }
  });

  it.each(["Thumb", "PieceInfo"])("blocks an unused image aliased by an omitted page's %s", async key => {
    const pdf = await fixture("ABC");
    const [a, b] = pdf.getPages();
    const image = pdf.context.register(pdf.context.stream(new Uint8Array([51, 100, 233]), {
      Type: "XObject", Subtype: "Image", ColorSpace: "DeviceRGB", BitsPerComponent: 8, Width: 1, Height: 1,
    }));
    a.node.setXObject(PDFName.of("Unused"), image);
    b.node.set(PDFName.of(key), key === "Thumb" ? image : pdf.context.obj({ App: { Private: image } }));
    const inputs = [await pdf.save()];
    const second = { ...first, page: 1 };
    await expect(writePdf(inputs, [[first]], false)).rejects.toThrow(/share.*resource/i);
    await expect(writePdf(inputs, [[second]], false)).rejects.toThrow(/share.*resource/i);
    expect(await writePdf(inputs, [[first, second], [{ ...first, page: 2 }]], false)).toHaveLength(2);
  });

  it.each(["OC", "FT", "OCProperties"])("preserves a Helvetica font aliased as /%s", async alias => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    const helvetica = await pdf.embedFont("Helvetica");
    page.node.setFontDictionary(PDFName.of(alias), helvetica.ref);
    page.node.addContentStream(pdf.context.register(pdf.context.stream(
      "BT /" + alias + " 12 Tf 20 20 Td (Hello) Tj ET",
    )));
    const inputs = [await pdf.save()];
    expect((await processPdf({ inputs })).count).toBe(1);
    const [bytes] = await writePdf(inputs, [[first]], false);
    const output = await PDFDocument.load(bytes);
    const fonts = output.getPage(0).node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
    expect(fonts.lookup(PDFName.of(alias), PDFDict).lookup(PDFName.of("BaseFont"))).toBe(PDFName.of("Helvetica"));
  });

  it("only reduces the embedded RGB image with explicit consent", async () => {
    const pdf = await fixture("A");
    const data = Uint8Array.from({ length: 1024 * 512 * 3 }, (_, i) => (i * i >> 7) % 251);
    const image = pdf.context.flateStream(data, {
      Type: "XObject", Subtype: "Image", ColorSpace: "DeviceRGB", BitsPerComponent: 8, Width: 1024, Height: 512,
    });
    pdf.getPage(0).node.setXObject(PDFName.of("Photo"), pdf.context.register(image));
    const bytes = await pdf.save();
    for (const reduce of [false, true]) {
      const [copy] = await writePdf([bytes], [[first]], reduce);
      const output = await PDFDocument.load(copy);
      const stream = output.context.enumerateIndirectObjects().map(([, value]) => value)
        .find((value): value is PDFRawStream => value instanceof PDFRawStream && value.dict.has(PDFName.of("Width")))!;
      expect(String(stream.dict.get(PDFName.of("Width")))).toBe(reduce ? "512" : "1024");
      if (reduce) expect(copy.length).toBeLessThan(bytes.length);
      else expect(stream.contents.length === image.contents.length &&
        stream.contents.every((value, index) => value === image.contents[index])).toBe(true);
    }
  });

  it("blocks protected and signed inputs before inspection or export", async () => {
    const signed = await fixture("A");
    signed.catalog.set(PDFName.of("AcroForm"), signed.context.obj({ Fields: [{ FT: "Sig" }] }));
    const encrypted = await fixture("B");
    encrypted.context.trailerInfo.Encrypt = encrypted.context.register(encrypted.context.obj({ Filter: "Standard" }));
    for (const [pdf, warning] of [[signed, /signed/i], [encrypted, /protected/i]] as const) {
      const inputs = [await pdf.save()];
      await expect(processPdf({ inputs })).rejects.toThrow(warning);
      await expect(writePdf(inputs, [[first]], false)).rejects.toThrow(warning);
    }
  });

  it.each(["layers", "form", "XFA", "widget"])("rejects unsupported %s on inspection and export", async feature => {
    const pdf = await fixture("A");
    const page = pdf.getPage(0);
    if (feature === "layers") {
      const layer = pdf.context.register(pdf.context.obj({ Type: "OCG" }));
      pdf.catalog.set(PDFName.of("OCProperties"), pdf.context.obj({ OCGs: [layer], D: { OFF: [layer] } }));
      page.node.Resources()!.set(PDFName.of("Properties"), pdf.context.obj({ Hidden: layer }));
      page.node.addContentStream(pdf.context.register(pdf.context.stream("/OC /Hidden BDC 0 0 50 50 re f EMC")));
    } else if (feature === "form") {
      pdf.getForm().createTextField("name").addToPage(page);
    } else if (feature === "XFA") {
      pdf.catalog.set(PDFName.of("AcroForm"), pdf.context.obj({ Fields: [], XFA: [] }));
    } else {
      page.node.set(PDFName.Annots, pdf.context.obj([{ Subtype: "Widget", Rect: [0, 0, 5, 5] }]));
    }
    const inputs = [await pdf.save({ updateFieldAppearances: false })];
    const warning = feature === "layers" ? /layer/i : /form/i;
    await expect(processPdf({ inputs })).rejects.toThrow(warning);
    await expect(writePdf(inputs, [[first]], false)).rejects.toThrow(warning);
  });

  it("allows an empty AcroForm without fields or XFA", async () => {
    const pdf = await fixture("A");
    pdf.catalog.set(PDFName.of("AcroForm"), pdf.context.obj({ Fields: [] }));
    const inputs = [await pdf.save()];
    expect((await processPdf({ inputs })).count).toBe(1);
    expect(await writePdf(inputs, [[first]], false)).toHaveLength(1);
  });

  it("caps blank ranges and rejects excessive totals at the worker boundary before reading files", async () => {
    const pages = Array(2000).fill(first);
    expect(splitPages(pages, "")[0]).toHaveLength(2000);
    expect.soft(splitPages([...pages, first], "  ").length).toBe(0);
    for (const groups of [[pages, [first]], [[...pages, first]], Array(101).fill([first])]) {
      await expect.soft(processPdf({ inputs: [], groups })).rejects.toThrow(/2,000|100 files/);
    }
  });

  async function open(labels = "AB") {
    vi.clearAllMocks();
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AA==");
    vi.stubGlobal("Worker", class {
      onmessage!: (event: unknown) => void;
      async postMessage(request: Parameters<typeof processPdf>[0]) {
        try { this.onmessage({ data: await processPdf(request) }); }
        catch (error) { this.onmessage({ data: { error: String(error) } }); }
      }
      terminate() {}
    });
    const bytes = await (await fixture(labels)).save();
    function mock(path: string | null, target: string | null = "out.pdf", fail = "") {
      vi.mocked(invoke).mockImplementation(async (command, args) => {
        if (command === "queue_sources") return queueSources(args);
        if (command === "queue_begin" || command === "queue_end") return;
        if (command === fail) throw Error("Read failed");
        return ({
          pick_file: path, inspect_input: { path, kind: "file", hasImages: false },
          read_document: bytes, save_file_dialog: target, publish_document: "out (2).pdf",
        })[command];
      });
    }
    mock("source.pdf");
    render(<App />);
    click("Files & PDFs");
    click("PDF Toolkit");
    await screen.findByRole("heading", { name: "PDF Toolkit" });
    click("Open PDF");
    await screen.findByLabelText("Include page 1");
    return mock;
  }

  it.each(["inspect_input", "read_document"])("keeps edits on cancel, clears stale actions on %s failure", async failure => {
    const mock = await open();
    expect(screen.getByLabelText(/Downsample/)).not.toBeChecked();
    mock("source.pdf", null);
    await act(async () => click("Export PDF"));
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "publish_document")).toBe(false);
    mock("source.pdf");
    click("Export PDF");
    await screen.findByText("Saved: out (2).pdf");
    mock(null);
    await act(async () => click("Open PDF"));
    expect(screen.getByRole("button", { name: "Send to" })).toBeVisible();
    mock("other.pdf", null, failure);
    click("Open PDF");
    expect(await screen.findByRole("alert")).toHaveTextContent("Read failed");
    expect(screen.getByLabelText("Include page 2")).toBeChecked();
    expect(screen.queryByRole("button", { name: "Send to" })).toBeNull();
  });

  it("updates the quality preview after a selection change and guards unsaved work", async () => {
    await open();
    fireEvent.click(screen.getByLabelText("Include page 1"));
    fireEvent.click(screen.getByLabelText(/Downsample/));
    expect(await screen.findByText(/Page 2 · Compressed/)).toBeVisible();
    click("Open PDF");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    expect(screen.getByLabelText("Include page 1")).not.toBeChecked();
    expect(screen.getByLabelText(/Downsample/)).toBeChecked();
  });

  it("bounds the number of split files and the total requested page references", async () => {
    await open("A".repeat(21));
    const ranges = screen.getByLabelText("Split ranges");
    const change = (count: number, part: string) =>
      fireEvent.change(ranges, { target: { value: Array(count).fill(part).join(",") } });
    const save = screen.getByRole("button", { name: "Export PDF" });
    change(101, "1");
    expect(save).toBeDisabled();
    change(100, "1-20");
    expect(save).toBeEnabled();
    change(96, "1-21");
    expect(save).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/2,000/);
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "publish_document")).toBe(false);
  });

  it("uses the edited selection for split ranges and publishes each part", async () => {
    const mock = await open();
    mock("more.pdf");
    click("Add PDF");
    await screen.findByLabelText("Include page 4");
    click("Move file 2 up");
    click("Move page 2 up");
    await act(async () => click("Rotate page 1"));
    fireEvent.click(screen.getByLabelText("Include page 3"));
    const ranges = screen.getByLabelText("Split ranges");
    fireEvent.change(ranges, { target: { value: "1-4" } });
    expect(screen.getByRole("button", { name: "Export PDF" })).toBeDisabled();
    fireEvent.change(ranges, { target: { value: "1-2, 3" } });
    click("Export PDF");
    await waitFor(() => expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "publish_document")).toHaveLength(2));
    const result = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "publish_document");
    const steps = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "queue_begin").map(([, args]) => args?.job);
    expect(steps).toHaveLength(2);
    expect(steps[0]).not.toBe(steps[1]);
    const writes = result as unknown as [string, Uint8Array, { headers: Record<string, string> }][];
    expect(writes.map(([, , options]) => options.headers["x-queue-job"])).toEqual(steps);
    const pages = await Promise.all(result.map(([, bytes]) => PDFDocument.load(bytes as unknown as Uint8Array)));
    expect(pages.map(pdf => pdf.getPages().map(page => page.getRotation().angle))).toEqual([[180, 0], [90]]);
  });
});
