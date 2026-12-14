import { Presets } from "../automation/Presets";
import { useState, useRef, useLayoutEffect } from "react";
import { Section } from "./Section";
import { PillSelector } from "./PillSelector";
import { invoke } from "../invoke";
import { usePersistentState } from "../useSettings";
import { useSourcePath } from "../workspace/inputs";
import type { Input } from "../workspace/catalog";
import { usePending, useToolStatus } from "../workspace/session";
import { SendTo } from "../workspace/SendTo";
import * as pdfjsLib from "pdfjs-dist";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.mjs", import.meta.url).toString();

function Check({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="wwk-check">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span className="wwk-check-box"><span className="check-icon">✓</span></span>
      <span>{label}</span>
    </label>
  );
}

async function renderPage(doc: pdfjsLib.PDFDocumentProxy, page: number) {
  const pg = await doc.getPage(page);
  const viewport = pg.getViewport({ scale: 1.5 });
  const canvas = document.createElement("canvas");
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await pg.render({ canvasContext: canvas.getContext("2d")!, viewport }).promise;
  const url = canvas.toDataURL("image/png");
  if (!url.startsWith("data:image/")) throw Error("Could not render the PDF preview.");
  return url;
}

async function dispose(resource: pdfjsLib.PDFDocumentProxy | pdfjsLib.PDFDocumentLoadingTask | null) {
  try { await resource?.destroy(); } catch (e) { console.error(e); }
}

export function PdfToImage() {
  const [pdfPath, setPdfPath] = useState("");
  const [fmt, setFmt] = usePersistentState("cipherloom.pdf.fmt", "WebP");
  const [quality, setQuality] = usePersistentState("cipherloom.pdf.quality", 85);
  const [margins, setMargins] = usePersistentState("cipherloom.pdf.margins", true);
  const [output, setOutput] = useState<{ path: string } | { error: string } | null>(null);
  const [converting, setConverting] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(1);
  const docRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pending, track] = usePending();
  useToolStatus(pending || converting, false);

  useLayoutEffect(() => () => {
    void dispose(docRef.current);
    docRef.current = null;
  }, []);

  const source = useSourcePath(async input => {
    if (!input) {
      void dispose(docRef.current);
      docRef.current = null;
      setPdfPath("");
      setPageCount(0);
      setPage(1);
      setPreviewUrl(null);
      setOutput(null);
      return;
    }
    const { path } = input;
    const b64 = await invoke<string>("read_file_base64", { path });
    const data = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const task = pdfjsLib.getDocument({ data });
    let doc: pdfjsLib.PDFDocumentProxy | undefined;
    let preview: string;
    try {
      doc = await task.promise;
      preview = await renderPage(doc, 1);
    } catch (e) {
      void dispose(doc ?? task);
      throw e;
    }
    const previous = docRef.current;
    docRef.current = doc;
    setPdfPath(path);
    setPageCount(doc.numPages);
    setPage(1);
    setPreviewUrl(preview);
    setOutput(null);
    void dispose(previous);
  });
  const field = source.field(pdfPath);
  const busy = pending || converting;

  const changePage = async (d: number) => {
    const doc = docRef.current;
    if (!doc || busy) return;
    const next = Math.max(1, Math.min(pageCount, page + d));
    setOutput(null);
    try {
      const url = await track(renderPage(doc, next));
      if (docRef.current !== doc) return;
      setPreviewUrl(url);
      setPage(next);
    } catch (e) {
      if (docRef.current === doc) setOutput({ error: String(e) });
    }
  };

  const handleConvert = async (input?: Input) => {
    const path = input?.path ?? pdfPath;
    if (!path || !docRef.current || busy) return;
    setConverting(true); setOutput(null);
    try {
      const pg = await docRef.current.getPage(input ? 1 : page);
      const vp = pg.getViewport({ scale: 150 / 72 });
      const off = document.createElement("canvas");
      off.width = vp.width; off.height = vp.height;
      const ctx = off.getContext("2d")!;
      if (!margins) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, off.width, off.height); }
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
      const png64 = off.toDataURL("image/png").split(",")[1];
      const r = await invoke<string>("save_pdf_page_image", { pngBase64: png64, pdfPath: path, format: fmt.toLowerCase(), quality });
      setOutput({ path: r });
    } catch (e) { setOutput({ error: String(e) }); }
    finally { setConverting(false); }
  };

  return (
    <div className="wwk-twocol">
      <div className="wwk-panel">
        <div className="wwk-panel-scroll">
          <Presets tool="pdf" disabled={busy} draft={{ fmt, quality, margins }}
            apply={o => {
              setFmt(o.fmt);
              setQuality(o.quality);
              setMargins(o.margins);
              setOutput(null);
            }} />
          <Section title="PDF Source">
            <div className="wwk-field-row">
              <input className="wwk-input" {...field} disabled={busy} placeholder="Select a PDF…" />
              <button className="wwk-btn" disabled={busy} onClick={() => source.select(() => invoke<string | null>(
                "pick_file", { title: "Select PDF", filters: [{ name: "PDF", extensions: ["pdf"] }] }
              ))}>📄 Browse</button>
            </div>
            {pageCount > 0 && <div className="dim" style={{ fontSize: 11, marginTop: 6 }}>{pageCount} pages</div>}
          </Section>
          <Section title="Output Format">
            <PillSelector options={["WebP", "PNG", "JPEG"]} value={fmt} onChange={setFmt} />
          </Section>
          <Section title="Quality">
            <div className="wwk-slider-row">
              <input type="range" className="wwk-slider" min={0} max={100} value={quality}
                onChange={e => setQuality(Number(e.target.value))} disabled={fmt === "PNG"} />
              <span className="wwk-slider-val">{quality}%</span>
            </div>
          </Section>
          <Section title="Options">
            <Check checked={margins} onChange={setMargins} label="Include margins" />
          </Section>
        </div>
        <div className="wwk-panel-pinned">
          {output && "error" in output && <div className="mono ws-save-error">Error: {output.error}</div>}
          {output && "path" in output && source.draftPath === undefined && <SendTo source="pdf" paths={[output.path]} />}
          <button className="wwk-btn primary block lg" disabled={busy || !field.value}
            onMouseDown={source.keepFocus} onClick={() => source.run(handleConvert)}>
            ⬇ {converting ? "Converting…" : "Convert PDF"}
          </button>
        </div>
      </div>

      <div className="wwk-panel">
        <div style={{ flex: 1, padding: 22, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <div className="row between center" style={{ marginBottom: 12 }}>
            <div className="wwk-section-label"><span>Preview</span></div>
            {pageCount > 1 && (
              <div className="row gap-2 center" style={{ fontSize: 12 }}>
                <button className="wwk-btn sm" onClick={() => changePage(-1)} disabled={busy || page <= 1}>‹</button>
                <span className="mono tnum">Page {page} / {pageCount}</span>
                <button className="wwk-btn sm" onClick={() => changePage(1)} disabled={busy || page >= pageCount}>›</button>
              </div>
            )}
          </div>
          <div className="wwk-preview" style={{ flexDirection: "column" }}>
            {previewUrl ? (
              <img src={previewUrl} alt="" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", borderRadius: 4 }} />
            ) : "Select a PDF to preview"}
          </div>
        </div>
      </div>
    </div>
  );
}
