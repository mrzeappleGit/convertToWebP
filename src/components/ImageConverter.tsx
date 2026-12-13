import { useState, useEffect } from "react";
import { Section } from "./Section";
import { PillSelector } from "./PillSelector";
import { invoke } from "../invoke";
import { usePersistentState } from "../useSettings";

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
  name: string;
  size: number;
  status: "pending" | "processing" | "done";
}

interface ConvertResult {
  filesProcessed: number;
  totalFiles: number;
  inputSizeBytes: number;
  outputSizeBytes: number;
  outputPaths: string[];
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
  const [stats, setStats] = useState("");
  const [queueFiles, setQueueFiles] = useState<QueueFile[]>([]);

  const browse = async (type: "file" | "folder", setter: (v: string) => void) => {
    const cmd = type === "folder" ? "pick_folder" : "pick_file";
    const args = type === "folder" ? { title: "Select folder" } : {
      title: "Select image", filters: [{ name: "Images", extensions: ["jpg","jpeg","png","gif","bmp","webp","tiff","avif"] }],
    };
    const path = await invoke<string | null>(cmd, args);
    if (path) setter(path);
  };

  useEffect(() => {
    if (!sourcePath) { setQueueFiles([]); return; }
    invoke<{ name: string; size: number; path: string }[]>("list_source_files", { sourcePath })
      .then(files => setQueueFiles(files.map(f => ({ name: f.name, size: f.size, status: "pending" as const }))))
      .catch(() => setQueueFiles([]));
  }, [sourcePath]);

  const targetSizeBytes = compress && sizeMode === "target"
    ? Math.round((Number(targetSize) || 0) * (targetUnit === "MB" ? 1048576 : 1024))
    : null;

  const handleRun = async () => {
    if (!sourcePath || !destPath) return;
    setRunning(true); setProgress(0); setStats("");
    setQueueFiles(prev => prev.map(f => ({ ...f, status: "pending" as const })));

    let unlisten: (() => void) | undefined;
    try {
      if (window.__TAURI_INTERNALS__) {
        const { listen } = await import("@tauri-apps/api/event");
        unlisten = await listen<{ current: number; total: number; file: string }>("convert-progress", (event) => {
          const { current, total } = event.payload;
          setProgress(Math.round(((current - 1) / total) * 100));
          setQueueFiles(prev => prev.map((f, i) => ({
            ...f,
            status: i < current - 1 ? "done" : i === current - 1 ? "processing" : "pending",
          })));
        });
      }
      const r = await invoke<ConvertResult>(
        "convert_images", { args: { sourcePath, destPath, format: format.toLowerCase(), quality, convert, compress, rename, resize, resizePercent, targetSizeBytes } }
      );
      setProgress(100);
      setQueueFiles(prev => prev.map(f => ({ ...f, status: "done" as const })));
      const saved = r.inputSizeBytes > 0 ? ((1 - r.outputSizeBytes / r.inputSizeBytes) * 100).toFixed(0) : "0";
      const files = r.filesProcessed === 1 ? "1 file" : `${r.filesProcessed} files`;
      setStats(`${files} · saved ${saved}% (${formatSize(r.inputSizeBytes)} input)`);
    } catch (e: any) { setStats(`Error: ${e}`); }
    finally { unlisten?.(); setRunning(false); }
  };

  return (
    <div className="wwk-twocol">
      <div className="wwk-panel">
        <div className="wwk-panel-scroll">
          <Section title="Source">
            <div className="wwk-field-row">
              <input className="wwk-input" value={sourcePath} onChange={e => setSourcePath(e.target.value)} placeholder="Drop a folder or file…" />
              <button className="wwk-btn" onClick={() => browse("folder", setSourcePath)}>📁 Folder</button>
            </div>
            <div style={{ height: 6 }} />
            <div className="wwk-field-row">
              <input className="wwk-input" value="" readOnly placeholder="Or pick a single file…" />
              <button className="wwk-btn" onClick={() => browse("file", setSourcePath)}>📄 File</button>
            </div>
          </Section>

          <Section title="Destination">
            <div className="wwk-field-row">
              <input className="wwk-input" value={destPath} onChange={e => setDestPath(e.target.value)} placeholder="Output folder" />
              <button className="wwk-btn" onClick={() => browse("folder", setDestPath)}>📁 Browse</button>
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
              {stats ? (
                <span style={{ color: "var(--primary)" }}>{stats}</span>
              ) : (
                <span className="dim">Ready to convert</span>
              )}
            </div>
            {progress > 0 && <span className="mono dim tnum">{progress}%</span>}
          </div>
          <div className="wwk-progress" style={{ marginBottom: 12 }}>
            <div className="wwk-progress-fill" style={{ width: `${progress}%` }} />
          </div>
          <button className="wwk-btn primary block lg" onClick={handleRun}
            disabled={running || !sourcePath || !destPath || (targetSizeBytes !== null && targetSizeBytes <= 0)}>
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
                <span className="mono dim tnum" style={{ fontSize: 10, flexShrink: 0 }}>{formatSize(f.size)}</span>
              </div>
            )) : "Select a source to populate the queue"}
          </div>
        </div>
      </div>
    </div>
  );
}
