import {
  degrees, JpegEmbedder, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream,
  PDFObjectCopier, PDFPage, PDFPageLeaf, PDFPageTree, type PDFObject,
} from "pdf-lib";
import { maxFiles, maxPages } from "./pdfSelection";

export type PageRef = { source: number; page: number; turns: number };
export type PdfRequest = { inputs: Uint8Array[]; groups?: PageRef[][]; downsample?: boolean };
export type PdfResult = { count: number; outputs: Uint8Array[] };
const name = PDFName.of;
const limit = 64 * 1024 * 1024;

// Every indirect object is inspected separately. Descend into direct dictionaries
// too, including fields inside the catalog and signature values inside widgets.
function checkFeatures(value: PDFObject, features: { forms: boolean; layers: boolean }) {
  if (value instanceof PDFArray) value.asArray().forEach(item => checkFeatures(item, features));
  if (!(value instanceof PDFDict)) return;
  const type = value.lookup(name("Type"));
  const subtype = value.lookup(name("Subtype"));
  const fieldType = value.lookup(name("FT"));
  if (type === name("Sig") || type === name("DocTimeStamp") || fieldType === name("Sig")
    || value.has(name("ByteRange")) || value.has(name("DocMDP"))) {
    throw Error("Signed PDFs and signature fields are unsupported. Open an unsigned copy.");
  }
  // Resource maps can assign arbitrary names (even /OC or /FT) to fonts.
  const canHaveLayer = type === name("Annot") || type === name("XObject") || subtype === name("Image")
    || subtype === name("Form") || (subtype instanceof PDFName && value.has(name("Rect")));
  if (type === name("OCG") || type === name("OCMD") || (canHaveLayer && value.has(name("OC")))) {
    features.layers = true;
  }
  if (fieldType instanceof PDFName || subtype === name("Widget")) features.forms = true;
  value.values().forEach(item => checkFeatures(item, features));
}

async function openPdf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: true });
  if (doc.isEncrypted || doc.context.trailerInfo.Encrypt) {
    throw Error("Protected PDFs are unsupported. Open an unprotected copy.");
  }
  const features = { forms: false, layers: doc.catalog.has(name("OCProperties")) };
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    checkFeatures(object instanceof PDFRawStream ? object.dict : object, features);
  }
  if (features.layers) throw Error("PDF layers are unsupported. Export a flattened copy with the intended layers visible.");
  const form = doc.catalog.lookup(name("AcroForm"));
  const fields = form instanceof PDFDict && form.lookup(name("Fields"));
  // Some writers leave an empty Fields array even when the last field is removed.
  if (features.forms || (doc.catalog.has(name("AcroForm")) && (
    !(form instanceof PDFDict) || form.has(name("XFA")) || !(fields instanceof PDFArray) || fields.size()
  ))) {
    throw Error("Interactive PDF forms are unsupported. Open a flattened copy.");
  }
  if (!doc.getPageCount()) throw Error("This PDF has no pages.");
  return doc;
}

async function inflateRgb(data: Uint8Array, size: number) {
  const reader = new Response(data.slice()).body!.pipeThrough(new DecompressionStream("deflate")).getReader();
  const pixels = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return pixels.subarray(0, offset);
      pixels.set(value, offset);
      offset += value.length;
    }
  } finally { await reader.cancel(); }
}

async function reduceImage(stream: PDFRawStream) {
  const { dict, contents } = stream;
  const get = (key: string) => dict.lookup(name(key));
  if (get("Subtype") !== name("Image") || get("ColorSpace") !== name("DeviceRGB")
    || Number(get("BitsPerComponent")) !== 8
    || ["Decode", "DecodeParms", "Mask", "SMask", "ImageMask", "Alternates"].some(key => dict.has(name(key)))) return;
  const w = Number(get("Width")), h = Number(get("Height"));
  if (![w, h].every(v => Number.isInteger(v) && v > 1) || w * h > 24_000_000 || Math.max(w, h) < 512) return;
  const width = Math.ceil(w / 2), height = Math.ceil(h / 2);
  const filter = get("Filter");
  let compressed: Uint8Array;
  if (filter === name("DCTDecode")) {
    const info = await JpegEmbedder.for(contents.slice());
    if (info.width !== w || info.height !== h || info.colorSpace !== "DeviceRGB") return;
    const bitmap = await createImageBitmap(new Blob([contents.slice()], { type: "image/jpeg" }), {
      imageOrientation: "none", colorSpaceConversion: "none",
    });
    try {
      if (bitmap.width !== w || bitmap.height !== h) return;
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
      const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
      if (jpeg.type !== "image/jpeg") return;
      compressed = new Uint8Array(await jpeg.arrayBuffer());
    } finally { bitmap.close(); }
  } else {
    if (filter && filter !== name("FlateDecode")) return;
    const pixels = filter ? await inflateRgb(contents, w * h * 3) : contents;
    if (pixels.length !== w * h * 3) throw Error("Invalid PDF image dimensions.");
    const small = new Uint8Array(width * height * 3);
    let i = 0;
    for (let y = 0; y < h; y += 2) {
      const row = y + 1 < h ? w * 3 : 0;
      for (let x = 0; x < w; x += 2) {
        const next = x + 1 < w ? 3 : 0;
        for (let j = 0; j < 3; j++) {
          const p = (y * w + x) * 3 + j;
          small[i++] = Math.round((pixels[p] + pixels[p + next] + pixels[p + row] + pixels[p + row + next]) / 4);
        }
      }
    }
    compressed = dict.context.flateStream(small).contents;
  }
  if (compressed.length >= contents.length) return;
  dict.set(name("Width"), PDFNumber.of(width));
  dict.set(name("Height"), PDFNumber.of(height));
  if (!filter) dict.set(name("Filter"), name("FlateDecode"));
  return PDFRawStream.of(dict, compressed);
}

async function compress(doc: PDFDocument, downsample: boolean) {
  for (const [ref, stream] of doc.context.enumerateIndirectObjects()) {
    if (!(stream instanceof PDFRawStream) || stream.dict.has(name("F"))) continue;
    const reduced = downsample && await reduceImage(stream);
    if (reduced) doc.context.assign(ref, reduced);
    else if (!stream.dict.has(name("Filter")) && !stream.dict.has(name("DecodeParms"))) {
      const bytes = doc.context.flateStream(stream.contents).contents;
      if (bytes.length + 24 < stream.contents.length) {
        stream.dict.set(name("Filter"), name("FlateDecode"));
        doc.context.assign(ref, PDFRawStream.of(stream.dict, bytes));
      }
    }
  }
}

// The copier retains entire resource dictionaries, including entries unused
// by the selected page. Follow inherited and nested resources, even when two
// different dictionaries alias the same graphics. Do not follow page links.
function checkSharedGraphics(source: PDFDocument, included: Set<PDFObject>) {
  if (!included.size || included.size === source.getPageCount()) return;
  const selected = new Set<PDFObject>(), omitted = new Set<PDFObject>();
  for (const { node, ref } of source.getPages()) {
    const seen = included.has(ref) ? selected : omitted;
    const other = seen === selected ? omitted : selected;
    // Include thumbnails and private page data along with inherited resources.
    // The copier severs the page-tree parent before following references.
    const pending: (PDFObject | undefined)[] = [node.Resources()];
    for (const [key, value] of node.entries()) {
      if (key !== PDFName.Parent) pending.push(value);
    }
    while (pending.length) {
      const item = source.context.lookup(pending.pop());
      if (!item || seen.has(item) || item instanceof PDFPageLeaf || item instanceof PDFPageTree) continue;
      seen.add(item);
      if (item instanceof PDFRawStream) {
        const dict = item.dict;
        const subtype = dict.lookup(name("Subtype"));
        if (other.has(item) && (subtype === name("Image") || subtype === name("Form") ||
          dict.lookup(PDFName.Type) === name("XObject") || dict.has(name("PatternType")) || dict.has(name("ShadingType")))) {
          throw Error("This selection shares graphics resources with omitted pages. Include those pages together.");
        }
        pending.push(dict);
      } else if (item instanceof PDFDict) {
        for (const value of item.values()) pending.push(value);
      } else if (item instanceof PDFArray) {
        for (const value of item.asArray()) pending.push(value);
      }
    }
  }
}

function copySelected(source: PDFDocument, output: PDFDocument, indices: number[]) {
  const selected = indices.map(index => source.getPage(index));
  const included = new Set<PDFObject>(selected.map(page => page.ref));
  checkSharedGraphics(source, included);
  const restore: (() => void)[] = [];
  try {
    // Disable local destinations outside this split. Keep the annotation's
    // appearance, then restore the source in memory for subsequent splits.
    for (const page of new Set(selected)) {
      for (const entry of page.node.Annots()?.asArray() ?? []) {
        const link = source.context.lookup(entry);
        if (!(link instanceof PDFDict) || link.lookup(name("Subtype")) !== name("Link")) continue;
        const action = link.lookup(name("A"));
        const local = action instanceof PDFDict && action.lookup(name("S")) === name("GoTo");
        const key = name(local ? "A" : "Dest");
        const dest = local ? action.lookup(name("D")) : link.lookup(key);
        if (dest instanceof PDFArray && !included.has(dest.get(0))) {
          const original = link.get(key)!;
          link.delete(key);
          restore.push(() => link.set(key, original));
        }
      }
    }
    // Start at each indirect reference so a link and its destination resolve
    // to the same copy. Only deliberate duplicates need another page dictionary.
    const copier = PDFObjectCopier.for(source.context, output.context);
    const seen = new Set<PDFPage>();
    return selected.map(page => {
      const ref = seen.has(page) ? output.context.register(copier.copy(page.node)) : copier.copy(page.ref);
      seen.add(page);
      const node = output.context.lookup(ref);
      if (!(node instanceof PDFPageLeaf)) throw Error("Invalid PDF page reference.");
      return PDFPage.of(node, ref, output);
    });
  } finally { restore.forEach(reset => reset()); }
}

export async function writePdf(inputs: Uint8Array[], groups: PageRef[][], downsample: boolean): Promise<Uint8Array[]> {
  if (groups.length > maxFiles || groups.reduce((n, group) => n + group.length, 0) > maxPages) {
    throw Error("Export up to 100 files and 2,000 pages total.");
  }
  if (!groups.length || groups.some(group => !group.length)) throw Error("Select at least one page per output.");
  const sources = await Promise.all(inputs.map(openPdf));
  const outputs: Uint8Array[] = [];
  let total = 0;
  for (const group of groups) {
    const output = await PDFDocument.create({ updateMetadata: false });
    const pages: PDFPage[] = [];
    // Copy each source in one pass so repeated pages share fonts and images
    // but receive independent page dictionaries and rotation values.
    for (const [source, doc] of sources.entries()) {
      const positions = group.flatMap((page, index) => page.source === source ? [index] : []);
      const copied = copySelected(doc, output, positions.map(i => group[i].page));
      positions.forEach((position, i) => { pages[position] = copied[i]; });
    }
    group.forEach(({ turns }, i) => {
      const page = pages[i];
      if (!page || !Number.isInteger(turns)) throw Error("Invalid PDF page or rotation.");
      page.setRotation(degrees((page.getRotation().angle + 90 * turns) % 360));
      output.addPage(page);
    });
    const visible = new Set(pages.map(page => page.ref));
    for (const [ref, object] of output.context.enumerateIndirectObjects()) {
      if (object instanceof PDFDict && object.lookup(PDFName.Type) === PDFName.Page && !visible.has(ref)) {
        throw Error("This selection references an omitted page. Include the linked pages together.");
      }
    }
    await compress(output, downsample);
    const bytes = await output.save({ useObjectStreams: true });
    total += bytes.length;
    if (bytes.length > limit || total > limit * 2) throw Error("Export exceeds 64 MiB per file or 128 MiB total.");
    const reopened = await openPdf(bytes);
    if (reopened.getPageCount() !== group.length ||
        reopened.getPages().some((p, i) => p.getRotation().angle !== pages[i].getRotation().angle)) {
      throw Error("Could not verify the exported pages.");
    }
    outputs.push(bytes);
  }
  return outputs;
}

export async function processPdf({ inputs, groups, downsample }: PdfRequest): Promise<PdfResult> {
  if (!groups) return { count: (await openPdf(inputs[0])).getPageCount(), outputs: [] };
  return { count: groups.length, outputs: await writePdf(inputs, groups, downsample === true) };
}

if (typeof document === "undefined" && typeof self !== "undefined") {
  self.onmessage = async ({ data }: MessageEvent<PdfRequest>) => {
    try { self.postMessage(await processPdf(data)); }
    catch (error) { self.postMessage({ error: String(error) }); }
  };
}
