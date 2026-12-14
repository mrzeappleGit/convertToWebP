import { Presets } from "../automation/Presets";
import { useState, useEffect, useRef } from "react";
import { Section } from "./Section";
import { PillSelector } from "./PillSelector";
import { invoke } from "../invoke";
import { usePersistentState } from "../useSettings";
import { useSourcePath } from "../workspace/inputs";
import type { Input } from "../workspace/catalog";
import { usePending, useToolStatus } from "../workspace/session";
import { submit } from "../automation/queue";
import { manualJob } from "./creativeJobs";
import { SendTo } from "../workspace/SendTo";

const ALL_FORMATS = ["WebP", "PNG", "JPEG", "JPEGLI", "AVIF", "TIFF", "BMP", "GIF", "ICO"];

function Check({ checked, onChange, label, sub }: { checked: boolean; onChange: (v: boolean) => void; label: string; sub?: string }) {
  return (
    <label className="wwk-check">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span className="wwk-check-box"><span className="check-icon">✓</span></span>
      <span>{label}{sub && <span className="dim" style={{ marginLeft: 6, fontSize: 11 }}>{sub}</span>}</span>
    </label>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

interface QueueFile {
  path: string;
  name: string;
  size: number;
  status: "pending" | "processing" | "done" | "failed" | "canceled";
}

interface ConvertResult {
  filesProcessed: number;
  totalFiles: number;
  inputSizeBytes: number;
  outputSizeBytes: number;
  outputPaths: string[];
}

async function listQueue(sourcePath: string): Promise<QueueFile[]> {
  const files = await invoke<{ path: string; name: string; size: number }[]>("list_source_files", { sourcePath });
  if (!files.length) throw Error("No supported images found.");
  return files.map(({ path, name, size }) => ({ path, name, size, status: "pending" }));
}

export function ImageConverter() {
  const [sourcePath, setSourcePath] = usePersistentState("cipherloom.converter.sourcePath", "");
  const [destPath, setDestPath] = usePersistentState("cipherloom.converter.destPath", "");
  const [format, setFormat] = usePersistentState("cipherloom.converter.format", "WebP");
  const [convert, setConvert] = usePersistentState("cipherloom.converter.convert", true);
  const [compress, setCompress] = usePersistentState("cipherloom.converter.compress", true);
  const [rename, setRename] = usePersistentState("cipherloom.converter.rename", false);
  const [resize, setResize] = usePersistentState("cipherloom.converter.resize", false);
  const [quality, setQuality] = usePersistentState("cipherloom.converter.quality", 82);
  const [sizeMode, setSizeMode] = usePersistentState<"quality" | "target">("cipherloom.converter.sizeMode", "quality");
  const [targetSize, setTargetSize] = usePersistentState("cipherloom.converter.targetSize", "200");
  const [targetUnit, setTargetUnit] = usePersistentState("cipherloom.converter.targetUnit", "KB");
  const [resizePercent, setResizePercent] = usePersistentState("cipherloom.converter.resizePercent", 75);
  const [progress, setProgress] = useState(0);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ stats: string; paths: string[] } | { error: string } | null>(null);
  const [queueFiles, setQueueFiles] = useState<QueueFile[]>([]);
  const [pending, track] = usePending();
  useToolStatus(pending || running, false);
  const filesRef = useRef<QueueFile[]>([]);
  const source = useSourcePath(async input => {
    const queue = input ? await listQueue(input.path) : [];
    filesRef.current = queue;
    selected.current = true;
    setQueueFiles(queue);
    setSourcePath(input?.path ?? "");
    setResult(null);
    setProgress(0);
  });
  const field = source.field(sourcePath);
  // A saved path is runnable once its queue arrives. A draft can replace it
  // immediately because Run awaits its own inspection and enumeration.
  const sourceReady = source.draftPath !== undefined ? !!source.draftPath.trim() : queueFiles.length > 0;
  const busy = pending || running;
  const browse = async (type: "file" | "folder", destination = false) => {
    const cmd = type === "folder" ? "pick_folder" : "pick_file";
    const args = type === "folder" ? { title: "Select folder" } : {
      title: "Select image", filters: [{ name: "Images", extensions: ["jpg","jpeg","png","gif","bmp","webp","tif","tiff","ico","avif"] }],
    };
    const pick = () => invoke<string | null>(cmd, args);
    if (!destination) return source.select(pick);
    const path = await track(pick());
    if (path) setDestPath(path);
  };

  // Populate the saved queue only on mount. An explicit selection wins even
  // when the restored path matches it and the old read finishes later.
  const restored = useRef(sourcePath);
  const selected = useRef(false);
  useEffect(() => {
    let canceled = false;
    if (restored.current) {
      listQueue(restored.current).then(files => {
        if (!canceled && !selected.current) { filesRef.current = files; setQueueFiles(files); }
      }).catch(() => { /* The saved source may no longer exist. */ });
    }
    return () => { canceled = true; };
  }, []);

  const targetSizeBytes = compress && sizeMode === "target"
    ? Math.round((Number(targetSize) || 0) * (targetUnit === "MB" ? 1048576 : 1024))
    : null;

  const handleRun = async (input?: Input) => {
    const path = input?.path ?? sourcePath;
    if (!path || !destPath || busy || !sourceReady) return;
    setRunning(true); setProgress(0); setResult(null);
    setQueueFiles(prev => prev.map(f => ({ ...f, status: "pending" as const })));

    try {
      const entries = filesRef.current;
      const jobs = entries.map(file => manualJob("convert_images", {
        args: { sourcePath: file.path, destPath, format: format.toLowerCase(), quality, convert, compress, rename,
          resize, resizePercent, targetSizeBytes },
      }));
      const status = (index: number, status: QueueFile["status"]) => setQueueFiles(prev =>
        prev.map((file, i) => i === index ? { ...file, status } : file));
      const results = await submit(jobs, {
        progress(index, value) {
          setProgress(Math.round((index + value) / entries.length * 100));
          status(index, "processing");
        },
        settle(index, result) {
          status(index, result.error ? "failed" : result.canceled ? "canceled" : "done");
        },
      }).done;
      const complete = results.flatMap(item => item.value ? [item.value as ConvertResult] : []);
      if (!complete.length) throw Error(results.find(item => item.error)?.error ?? "Canceled");
      const r = {
        filesProcessed: complete.length, outputPaths: complete.flatMap(item => item.outputPaths),
        inputSizeBytes: complete.reduce((n, item) => n + item.inputSizeBytes, 0),
        outputSizeBytes: complete.reduce((n, item) => n + item.outputSizeBytes, 0),
      };
      setProgress(100);
      const saved = r.inputSizeBytes > 0 ? ((1 - r.outputSizeBytes / r.inputSizeBytes) * 100).toFixed(0) : "0";
      const files = r.filesProcessed === 1 ? "1 file" : `${r.filesProcessed} files`;
      const partial = results.length > complete.length ? " · See Queue for unfinished files" : "";
      setResult({ stats: `${files} · saved ${saved}% (${formatSize(r.inputSizeBytes)} input)${partial}`, paths: r.outputPaths });
    } catch (e) { setResult({ error: String(e) }); }
    finally { setRunning(false); }
  };

  return (
    <div className="wwk-twocol">
      <div className="wwk-panel">
        <div className="wwk-panel-scroll">
          <Presets tool="converter" disabled={busy} draft={{ format, convert, compress, rename, resize, quality, sizeMode, targetSize, targetUnit, resizePercent }}
            apply={o => {
              setFormat(o.format);
              setConvert(o.convert);
              setCompress(o.compress);
              setRename(o.rename);
              setResize(o.resize);
              setQuality(o.quality);
              setSizeMode(o.sizeMode);
              setTargetSize(o.targetSize);
              setTargetUnit(o.targetUnit);
              setResizePercent(o.resizePercent);
              setResult(null);
              setProgress(0);
            }} />
          <Section title="Source">
            <div className="wwk-field-row">
              <input className="wwk-input" {...field} disabled={busy} placeholder="Drop a folder or file…" />
              <button className="wwk-btn" disabled={busy} onClick={() => browse("folder")}>📁 Folder</button>
            </div>
            <div style={{ height: 6 }} />
            <div className="wwk-field-row">
              <input className="wwk-input" value="" readOnly placeholder="Or pick a single file…" />
              <button className="wwk-btn" disabled={busy} onClick={() => browse("file")}>📄 File</button>
            </div>
          </Section>

          <Section title="Destination">
            <div className="wwk-field-row">
              <input className="wwk-input" value={destPath} onChange={e => setDestPath(e.target.value)} placeholder="Output folder" />
              <button className="wwk-btn" disabled={busy} onClick={() => browse("folder", true)}>📁 Browse</button>
            </div>
          </Section>

          <Section title="Output Format">
            <PillSelector options={ALL_FORMATS} value={format} onChange={setFormat} />
          </Section>

          <Section title="Options">
            <Check checked={convert} onChange={setConvert} label="Convert" sub={`→ .${format.toLowerCase()}`} />
            <Check checked={compress} onChange={setCompress} label="Compress" />
            {compress && (
              <div style={{ marginLeft: 25, marginRight: 4 }}>
                <PillSelector
                  options={[{ value: "quality", label: "Quality" }, { value: "target", label: "Target size" }]}
                  value={sizeMode} onChange={v => setSizeMode(v as "quality" | "target")} />
                {sizeMode === "quality" ? (
                  <>
                    <div className="dim" style={{ fontSize: 11, marginTop: 6 }}>Quality target — higher keeps more detail</div>
                    <div className="wwk-slider-row">
                      <input type="range" className="wwk-slider" min={0} max={100} value={quality} onChange={e => setQuality(Number(e.target.value))} />
                      <span className="wwk-slider-val">{quality}%</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="dim" style={{ fontSize: 11, marginTop: 6 }}>Max size per image — quality and resolution adjust automatically</div>
                    <div className="wwk-field-row" style={{ marginTop: 6 }}>
                      <input className="wwk-input" type="number" min={1} value={targetSize}
                        onChange={e => setTargetSize(e.target.value)} placeholder="e.g. 200" style={{ maxWidth: 110 }} />
                      <PillSelector options={["KB", "MB"]} value={targetUnit} onChange={setTargetUnit} />
                    </div>
                  </>
                )}
              </div>
            )}
            <Check checked={rename} onChange={setRename} label="Rename to slug" sub="kebab-case, ascii-safe" />
            <Check checked={resize} onChange={setResize} label="Resize" />
            {resize && (
              <div style={{ marginLeft: 25, marginRight: 4 }}>
                <div className="dim" style={{ fontSize: 11, marginTop: -2 }}>Scale relative to original dimensions</div>
                <div className="wwk-slider-row">
                  <input type="range" className="wwk-slider" min={1} max={100} value={resizePercent} onChange={e => setResizePercent(Number(e.target.value))} />
                  <span className="wwk-slider-val">{resizePercent}%</span>
                </div>
              </div>
            )}
          </Section>
        </div>

        <div className="wwk-panel-pinned">
          <div className="row between center" style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 11.5 }}>
              {!result ? <span className="dim">Ready to convert</span>
                : "error" in result ? <div className="ws-save-error">Error: {result.error}</div>
                : <span style={{ color: "var(--primary)" }}>{result.stats}</span>}
            </div>
            {progress > 0 && <span className="mono dim tnum">{progress}%</span>}
          </div>
          <div className="wwk-progress" style={{ marginBottom: 12 }}>
            <div className="wwk-progress-fill" style={{ width: `${progress}%` }} />
          </div>
          {result && "paths" in result && source.draftPath === undefined &&
            <SendTo source="converter" paths={result.paths} />}
          <button className="wwk-btn primary block lg" onMouseDown={source.keepFocus} onClick={() => source.run(handleRun)}
            disabled={busy || !sourceReady || !destPath || (targetSizeBytes !== null && targetSizeBytes <= 0)}>
            ▶ {running ? "Converting…" : "Run"}
          </button>
        </div>
      </div>

      <div className="wwk-panel">
        <div style={{ flex: "0 0 48%", minHeight: 0, padding: 22, paddingBottom: 11, display: "flex", flexDirection: "column" }}>
          <Section title="Preview" />
          <div className="wwk-preview">IMAGE PREVIEW</div>
        </div>
        <div style={{ flex: 1, minHeight: 0, padding: "11px 22px 22px", display: "flex", flexDirection: "column" }}>
          <div className="row between center" style={{ marginBottom: 12 }}>
            <div className="wwk-section-label"><span>Queue</span></div>
            <span className="mono dim tnum" style={{ fontSize: 11 }}>{queueFiles.length ? `${queueFiles.length} file${queueFiles.length > 1 ? "s" : ""}` : "No files"}</span>
          </div>
          <div className="wwk-queue" style={queueFiles.length ? { overflowY: "auto" } : { display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 12 }}>
            {queueFiles.length ? queueFiles.map((f, i) => (
              <div key={i} style={{
                display: "flex", alignItems: "center", gap: 8,
                padding: "3px 8px", fontSize: 12,
                background: f.status === "processing" ? "var(--surface-hover)" : "transparent",
                borderRadius: 3,
              }}>
                <span style={{
                  width: 6, height: 6, borderRadius: "50%", flexShrink: 0,
                  background: f.status === "done" ? "var(--primary)" :
                              f.status === "processing" ? "#e8a32e" : "var(--text-dim)",
                }} />
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
                {(f.status === "failed" || f.status === "canceled") && <span>{f.status}</span>}
                <span className="mono dim tnum" style={{ fontSize: 10, flexShrink: 0 }}>{formatSize(f.size)}</span>
              </div>
            )) : "Select a source to populate the queue"}
          </div>
        </div>
      </div>
    </div>
  );
}
