import { Presets } from "../automation/Presets";
import { useId, useRef, useState } from "react";
import { invoke } from "../invoke";
import { images } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { decodeText, encodeText } from "./base64Text";
import { copyText, pickFile, savePath, ToolPanel } from "./ToolPanel";

type Mode = "Encode" | "Decode";
type Kind = "Text" | "Image";
type DraftKey = "Encode Text" | "Decode Text" | "Decode Image";
type Draft = { value: string; dirty: boolean };
type Raster = { mime: string; extension: string; encoded: string; preview: string };
type Result = { text: string } | { raster: Raster };
const emptyDraft = { value: "", dirty: false };
const previewLimit = 8192;

function convertLargeText(value: string, encode: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./base64Text.worker.ts", import.meta.url), { type: "module" });
    const failed = () => {
      worker.terminate();
      reject(Error("Could not convert this text."));
    };
    worker.onerror = failed;
    worker.onmessageerror = failed;
    worker.onmessage = ({ data }: MessageEvent<{ text: string } | { error: string }>) => {
      worker.terminate();
      if ("text" in data) resolve(data.text);
      else reject(data.error);
    };
    try {
      worker.postMessage({ value, encode });
    } catch {
      failed();
    }
  });
}

export function Base64() {
  const [mode, setMode] = useState<Mode>("Encode");
  const [kind, setKind] = useState<Kind>("Text");
  const [drafts, setDrafts] = useState<Partial<Record<DraftKey, Draft>>>({});
  const [source, setSource] = useState<string>();
  const [dataUrl, setDataUrl] = useState(false);
  const [result, setResult] = useState<Result>();
  const [saved, setSaved] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [busy, track] = usePending();
  const revision = useRef(0);
  const previewNote = useId();
  const encode = mode === "Encode";
  const fileInput = encode && kind === "Image";
  const key: DraftKey = encode ? "Encode Text" : kind === "Text" ? "Decode Text" : "Decode Image";
  const draft = drafts[key] ?? emptyDraft;
  const raster = result && "raster" in result ? result.raster : undefined;
  const text = result && "text" in result ? result.text : undefined;
  const copyValue = fileInput && raster
    ? (dataUrl ? `data:${raster.mime};base64,${raster.encoded}` : raster.encoded)
    : text;
  const truncated = copyValue !== undefined && copyValue.length > previewLimit;

  useToolStatus(busy, Object.values(drafts).some(draft => draft.dirty));

  function clearActions() {
    setSaved(undefined);
    setCopied(false);
    setError("");
  }

  function invalidate() {
    clearActions();
    setResult(undefined);
    return ++revision.current;
  }

  function markClean() {
    if (fileInput) return;
    setDrafts(drafts => ({ ...drafts, [key]: { ...draft, dirty: false } }));
  }

  const select = useInputLoader(async ({ path }) => {
    const current = revision.current;
    clearActions();
    try {
      await track(invoke<void>("validate_raster_file", { path }));
      if (revision.current !== current) throw Error("The draft changed while the image was opening.");
      invalidate();
      setDrafts({});
      setMode("Encode");
      setKind("Image");
      setSource(path);
    } catch (error) {
      if (revision.current === current) setResult(undefined);
      throw error;
    }
  });

  async function convert() {
    const current = invalidate();
    try {
      if (fileInput && source) {
        const raster = await track(invoke<Raster>("encode_raster", { path: source }));
        if (revision.current === current) setResult({ raster });
      } else if (kind === "Image") {
        const raster = await track(invoke<Raster>("decode_raster", { data: draft.value }));
        if (revision.current === current) setResult({ raster });
      } else {
        const text = draft.value.length >= 64 * 1024
          ? await track(convertLargeText(draft.value, encode))
          : (encode ? encodeText : decodeText)(draft.value);
        if (revision.current === current) setResult({ text });
      }
    } catch (error) {
      if (revision.current === current) setError(String(error));
    }
  }

  async function copy() {
    if (copyValue === undefined) return;
    const current = revision.current;
    setCopied(false);
    setError("");
    try {
      await track(copyText(copyValue));
      if (revision.current !== current) return;
      setCopied(true);
      markClean();
    } catch (error) {
      if (revision.current !== current) return;
      clearActions();
      setError(String(error));
    }
  }

  async function save() {
    if (!raster) return;
    const current = revision.current;
    await track((async () => {
      try {
        const path = await savePath("decoded." + raster.extension, raster.extension);
        if (!path || revision.current !== current) return;
        clearActions();
        const actual = await invoke<string>("save_raster", { path, data: draft.value });
        if (revision.current !== current) return;
        setSaved(actual);
        markClean();
      } catch (error) {
        if (revision.current !== current) return;
        clearActions();
        setError(String(error));
      }
    })());
  }

  return (
    <ToolPanel
      presets={<Presets tool="base64" disabled={busy} draft={{ mode, kind, dataUrl }}
        apply={o => {
          invalidate();
          setMode(o.mode);
          setKind(o.kind);
          setDataUrl(o.dataUrl);
        }} />}
      title="Base64 Encoder" busy={busy} error={error}>
      <div className="tool-row" role="group" aria-label="Operation">
        {(["Encode", "Decode"] as const).map(value => (
          <button type="button" key={value} className={mode === value ? "wwk-btn primary" : "wwk-btn"} aria-pressed={mode === value}
            onClick={() => { if (mode !== value) { invalidate(); setMode(value); } }}>{value}</button>
        ))}
      </div>
      <div className="tool-row" role="group" aria-label="Content type">
        {(["Text", "Image"] as const).map(value => (
          <button type="button" key={value} className={kind === value ? "wwk-btn primary" : "wwk-btn"} aria-pressed={kind === value}
            onClick={() => { if (kind !== value) { invalidate(); setKind(value); } }}>{value}</button>
        ))}
      </div>
      <section className="tool-section">
        {kind === "Image" && (
          <p className="tool-note">Up to 10 MiB. PNG, JPEG, WebP, BMP, TIFF or GIF.</p>
        )}
        {fileInput ? (
          <div className="tool-row">
            <button className="wwk-btn" disabled={busy}
              onClick={() => void select(() => pickFile("Open an image", "Images", images), "file", invalidate)}>
              Open image
            </button>
            {source && <span className="tool-note" title={source}>{source.split(/[\\/]/).pop()}</span>}
          </div>
        ) : (
          <label>
            {encode ? "Text input" : "Base64 input"}
            <textarea className="wwk-textarea mono developer-textarea"
              rows={5} value={draft.value} spellCheck={false}
              onChange={event => {
                invalidate();
                setDrafts({ ...drafts, [key]: { value: event.target.value, dirty: true } });
              }} />
          </label>
        )}
        <div className="tool-row">
          <button className="wwk-btn primary" disabled={busy || (fileInput ? !source : !draft.value)}
            onClick={convert}>Convert</button>
        </div>
      </section>
      {result && (
        <section className="tool-section">
          {raster && <img alt="Image preview" src={raster.preview}
            style={{ display: "block", maxWidth: "100%", maxHeight: 192, objectFit: "contain" }} />}
          {fileInput && (
            <label className="tool-row">
              Output format
              <select className="wwk-input" value={dataUrl ? "url" : "raw"} disabled={busy}
                onChange={event => { clearActions(); setDataUrl(event.target.value === "url"); }}>
                <option value="raw">Raw Base64</option>
                <option value="url">Data URL</option>
              </select>
            </label>
          )}
          {copyValue !== undefined && (
            <label>
              {encode ? "Base64 result" : "Text result"}
              <textarea className="wwk-textarea mono developer-textarea"
                rows={4} value={copyValue.slice(0, previewLimit)} readOnly
                aria-describedby={truncated ? previewNote : undefined} />
            </label>
          )}
          {truncated && <p className="tool-note" id={previewNote}>
            Preview shows the first 8,192 characters. Copy result includes the full value.
          </p>}
          <div className="tool-row">
            {copyValue !== undefined && <button className="wwk-btn" disabled={busy} onClick={copy}>Copy result</button>}
            {!encode && raster && <button className="wwk-btn" disabled={busy} onClick={save}>Save image</button>}
            {copied && <span role="status">Copied</span>}
          </div>
          {saved && <SendTo source="base64" paths={[saved]} />}
        </section>
      )}
    </ToolPanel>
  );
}
