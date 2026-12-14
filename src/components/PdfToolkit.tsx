import { Presets } from "../automation/Presets";
import { useRef, useState } from "react";
import { captureSources, submit, type JobSpec, type SourceStamp } from "../automation/queue";
import { publishDocument, readDocument } from "../documents";
import { inspect, useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { splitPages } from "./pdfSelection";
import type { PageRef, PdfRequest, PdfResult } from "./pdfEdit.worker";
import { pickFile, savePath, ToolPanel } from "./ToolPanel";

type Source = { path: string; bytes: Uint8Array; stamp: SourceStamp };
type Row = PageRef & { include: boolean };
type Preview = { url: string; row: Row };
const limit = 64 * 1024 * 1024;
const filename = (path: string) => path.split(/[\\/]/).pop()!;
const size = (bytes: number) => bytes.toLocaleString() + " bytes";

async function edit(request: PdfRequest, signal?: AbortSignal) {
  signal?.throwIfAborted();
  let abort!: () => void;
  const worker = new Worker(new URL("./pdfEdit.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<PdfResult>((resolve, reject) => {
      abort = () => reject(Error("Canceled"));
      signal?.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }) => data.error ? reject(Error(data.error)) : resolve(data);
      worker.onerror = event => reject(Error(event.message || "PDF processing failed."));
      worker.postMessage(request);
    });
  } finally {
    signal?.removeEventListener("abort", abort);
    worker.terminate();
  }
}

type PdfOutput = { path: string; size: number };
const exportPart: JobSpec["execute"] = async ({ signal, job, target }, settings) => {
  const { inputs, group, downsample } = settings as { inputs: string[]; group: PageRef[]; downsample: boolean };
  const bytes: Uint8Array[] = [];
  for (const path of inputs) {
    signal.throwIfAborted();
    bytes.push(await readDocument(path, limit, job));
  }
  const { outputs: [part] } = await edit({ inputs: bytes, groups: [group], downsample }, signal);
  signal.throwIfAborted();
  return { path: await publishDocument(target, part, job), size: part.length };
};
const pdfPath = (value: unknown) => (value as PdfOutput).path;

async function renderPage(bytes: Uint8Array, row: Row, downsample: boolean): Promise<Preview> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.mjs", import.meta.url).toString();
  // PDF.js takes ownership of the buffer. Keep the original available for export.
  const data = downsample
    ? (await edit({ inputs: [bytes], groups: [[{ ...row, source: 0 }]], downsample })).outputs[0]
    : bytes.slice();
  const task = pdfjs.getDocument({ data, isEvalSupported: false, maxImageSize: 24_000_000 });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(downsample ? 1 : row.page + 1);
    const rotation = page.rotate + (downsample ? 0 : row.turns * 90);
    const bounds = page.getViewport({ scale: 1, rotation });
    const viewport = page.getViewport({ scale: 1200 / Math.max(bounds.width, bounds.height), rotation });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext("2d")!, viewport }).promise;
    return { row, url: canvas.toDataURL() };
  } finally { await task.destroy(); }
}

export function PdfToolkit() {
  const [files, setFiles] = useState<Source[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [ranges, setRanges] = useState("");
  const [reduce, setReduce] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [saved, setSaved] = useState<{ paths: string[]; bytes: number }>();
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, track] = usePending();
  const revision = useRef(0);
  useToolStatus(busy, dirty);

  const selected = rows.filter(row => row.include);
  const positions = new Map(selected.map((row, index) => [row, index + 1]));
  const groups = splitPages(selected, ranges);
  const inputBytes = files.reduce((sum, file) => sum + file.bytes.length, 0);
  const difference = inputBytes - (saved?.bytes ?? 0);
  function change(next: Row[]) {
    setRows(next);
    setDirty(true);
    setSaved(undefined);
    setError("");
  }

  async function load(path: string, append: boolean) {
    const token = ++revision.current;
    const existing = append ? files : [];
    const [source] = await captureSources([path]);
    if ("Err" in source) throw Error(source.Err);
    const bytes = await readDocument(path, limit);
    if (append && inputBytes + bytes.length > 2 * limit) throw Error("Choose up to 128 MiB of PDFs in total.");
    const { count } = await edit({ inputs: [bytes] });
    const pages = Array.from({ length: count }, (_, page) => ({ source: existing.length, page, turns: 0, include: true }));
    const image = await renderPage(bytes, pages[0], append && reduce);
    if (token !== revision.current) throw Error("A newer PDF was selected.");
    setFiles([...existing, { path, bytes, stamp: source.Ok }]);
    change(append ? [...rows, ...pages] : pages);
    setPreview(image);
    if (!append) {
      setDirty(false);
      setRanges("");
      setReduce(false);
    }
  }

  const open = useInputLoader(async ({ path }) => {
    setSaved(undefined);
    setError("");
    await track(load(path, false));
  });

  // An addition keeps the draft intact. Only replacing the list uses the discard guard.
  async function add() {
    const input = await inspect(() => pickFile("Add PDF", "PDF", ["pdf"]), "file");
    if (!input) return;
    if (!/\.pdf$/i.test(input.path)) throw Error("Choose a PDF file.");
    await load(input.path, true);
  }

  function run(action: () => Promise<void>) {
    setError("");
    void track(action()).catch(reason => {
      setSaved(undefined);
      setError(String(reason));
    });
  }

  function orderFiles(from: number, to: number) {
    const order = files.map((_, i) => i);
    order.splice(to, 0, ...order.splice(from, 1));
    setFiles(order.map(i => files[i]));
    change(order.flatMap((index, source) => rows.filter(row => row.source === index).map(row => ({ ...row, source }))));
    setPreview(undefined);
  }

  function movePage(from: number, to: number) {
    const next = rows.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    change(next);
  }

  function show(row: Row, downsample = reduce) {
    setPreview(undefined);
    run(async () => setPreview(await renderPage(files[row.source].bytes, row, downsample)));
  }

  async function save() {
    const target = await savePath(groups.length > 1 ? "part.pdf" : "edited.pdf", "pdf");
    if (!target) return;
    setSaved(undefined);
    const stem = target.replace(/\.pdf$/i, "");
    const jobs = groups.map((group, i): JobSpec => {
      const slots = [...new Set(group.map(row => row.source))];
      const inputs = slots.map(index => files[index].path);
      const sources = slots.map(index => files[index].stamp);
      return {
        label: "PDF Toolkit", tool: "pdfkit", path: inputs[0], dependencies: inputs.slice(1), sources,
        target: groups.length === 1 ? stem + ".pdf" : stem + "-" + (i + 1) + ".pdf",
        branch: groups.length === 1 ? "Export PDF" : "Part " + (i + 1),
        settings: { inputs, group: group.map(row => ({ ...row, source: slots.indexOf(row.source) })), downsample: reduce },
        execute: exportPart, output: pdfPath,
      };
    });
    const results = await submit(jobs).done;
    const completed = results.flatMap(result => result.value ? [result.value as PdfOutput] : []);
    if (completed.length) setSaved({
      paths: completed.map(item => item.path), bytes: completed.reduce((n, item) => n + item.size, 0),
    });
    if (completed.length < jobs.length) setError(results.find(item => item.error)?.error ?? "Canceled");
    else setDirty(false);
  }

  return <ToolPanel
    presets={<Presets tool="pdfkit" disabled={busy || !files.length} draft={{ reduce }}
      apply={o => {
        change(rows);
        setReduce(o.reduce);
        setPreview(undefined);
      }} />}
    title="PDF Toolkit" busy={busy} error={error}
    description="Open a PDF to start a new list. Add more to merge. Up to 64 MiB each and 128 MiB total.">
    <div className="tool-row">
      <button className="wwk-btn" disabled={busy} onClick={() => void open(
        () => pickFile("Open PDF", "PDF", ["pdf"]), "file", () => setSaved(undefined),
      )}>Open PDF</button>
      <button className="wwk-btn" disabled={busy || !files.length} onClick={() => run(add)}>Add PDF</button>
      <button className="wwk-btn primary" disabled={busy || !groups.length} onClick={() => run(save)}>Export PDF</button>
      {groups.length > 0 && <span>{groups.length} output{groups.length === 1 ? "" : "s"}</span>}
    </div>
    {saved && <>
      {saved.paths.length === groups.length && <p role="status">All inputs {size(inputBytes)} · Output {size(saved.bytes)} ·
        {difference < 0 ? " Larger by " : " Saved "}{size(Math.abs(difference))}</p>}
      <SendTo source="pdfkit" paths={saved.paths} />
    </>}
    {files.length > 0 && <fieldset disabled={busy} className="tool-grid" style={{ minWidth: 0, padding: 0, border: 0 }}>
      <div className="tool-section">
        <h2>Files</h2>
        {files.map((file, i) => <div className="tool-row" key={i}>
          <strong title={file.path}>{i + 1}. {filename(file.path)}</strong>
          <button className="wwk-btn sm" aria-label={"Move file " + (i + 1) + " up"} disabled={!i}
            onClick={() => orderFiles(i, i - 1)}>↑</button>
          <button className="wwk-btn sm" aria-label={"Move file " + (i + 1) + " down"} disabled={i === files.length - 1}
            onClick={() => orderFiles(i, i + 1)}>↓</button>
        </div>)}
        {files.length > 1 && <p className="tool-note">Moving a file regroups pages by file.</p>}
        <h2>Page order · {selected.length} selected</h2>
        <div style={{ maxHeight: "42vh", overflow: "auto" }}>
          {rows.map((row, i) => <div key={i} className="tool-row" style={{ padding: "4px 0", gap: 6 }}>
            <span className="tool-note">{positions.get(row) ?? "–"}</span>
            <input type="checkbox" aria-label={"Include page " + (i + 1)} checked={row.include}
              onChange={() => change(rows.with(i, { ...row, include: !row.include }))} />
            <button className="wwk-btn sm" title={files[row.source].path} aria-label={"Preview page " + (i + 1)}
              onClick={() => show(row)}>File {row.source + 1} · p. {row.page + 1} · +{row.turns * 90}°</button>
            <button className="wwk-btn sm" disabled={!i} aria-label={"Move page " + (i + 1) + " up"}
              onClick={() => movePage(i, i - 1)}>↑</button>
            <button className="wwk-btn sm" disabled={i === rows.length - 1} aria-label={"Move page " + (i + 1) + " down"}
              onClick={() => movePage(i, i + 1)}>↓</button>
            <button className="wwk-btn sm" aria-label={"Rotate page " + (i + 1)} onClick={() => {
              const updated = { ...row, turns: (row.turns + 1) % 4 };
              change(rows.with(i, updated));
              show(updated);
            }}>↻</button>
            <button className="wwk-btn sm" aria-label={"Duplicate page " + (i + 1)}
              onClick={() => change(rows.toSpliced(i + 1, 0, { ...row }))}>Copy</button>
          </div>)}
        </div>
      </div>
      <div className="tool-section">
        <label>Split ranges
          <input className="wwk-input" aria-label="Split ranges" value={ranges} placeholder="1-3, 4-6"
            onChange={event => { change(rows); setRanges(event.target.value); }} />
        </label>
        <p className="tool-note">Use selected page positions. Each comma starts a new file with a numbered suffix.
          Leave blank for one merged PDF.</p>
        {!groups.length && <p role="alert">Select pages and use valid ranges within the selection.
          Split up to 100 files and 2,000 pages total.</p>}
        <label><input type="checkbox" checked={reduce} onChange={event => {
          change(rows);
          setReduce(event.target.checked);
          const page = preview && positions.has(preview.row) ? preview.row : selected[0];
          if (page) show(page, event.target.checked);
          else setPreview(undefined);
        }} /> Downsample large RGB images</label>
        <p className="tool-note">Lossless compression preserves text and vectors. Optional downsampling halves the dimensions
          of eligible JPEG and RGB images when smaller. JPEG quality is 85%.</p>
        <h2>Quality preview</h2>
        {preview && rows.includes(preview.row) ? <figure>
          <figcaption>File {preview.row.source + 1} · Page {preview.row.page + 1} · {reduce ? "Compressed" : "Original quality"}</figcaption>
          <img src={preview.url} alt="PDF page preview" style={{ width: "100%", maxHeight: "55vh", objectFit: "contain" }} />
        </figure> : <p className="tool-note">Select a page number to preview it.</p>}
      </div>
    </fieldset>}
  </ToolPanel>;
}
