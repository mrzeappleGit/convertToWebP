import { Presets } from "../automation/Presets";
import { useState, useEffect, useRef } from "react";
import { Section } from "./Section";
import { PillSelector } from "./PillSelector";
import { queueManual } from "./creativeJobs";
import { usePersistentState } from "../useSettings";
import { useVideoPaths } from "./useVideoPaths";
import type { Input } from "../workspace/catalog";
import { useToolStatus } from "../workspace/session";
import { useDesktopEvent } from "../workspace/desktop";
import { SendTo } from "../workspace/SendTo";

const UNIT_BYTES: Record<string, number> = { MB: 1048576, GB: 1073741824 };

interface CompressResult {
  outputPath: string;
  inputSizeBytes: number;
  outputSizeBytes: number;
  targetSizeBytes: number;
  videoKbps: number;
  audioKbps: number;
  resolution: string;
  durationSecs: number;
}

function formatSize(bytes: number): string {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

export function VideoCompressor() {
  const [src, setSrc] = usePersistentState("cipherloom.vcompress.src", "");
  const [dest, setDest] = usePersistentState("cipherloom.vcompress.dest", "");
  const [fmt, setFmt] = usePersistentState("cipherloom.vcompress.fmt", "mp4");
  const [size, setSize] = usePersistentState("cipherloom.vcompress.size", "25");
  const [unit, setUnit] = usePersistentState("cipherloom.vcompress.unit", "MB");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<CompressResult | null>(null);
  const [error, setError] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const logEnd = useRef<HTMLDivElement>(null);

  const currentJob = useRef("");
  useDesktopEvent<[string, string]>("compress-log", ([job, line]) => {
    if (currentJob.current === job) setLog(p => [...p, line]);
  });
  useEffect(() => { logEnd.current?.scrollIntoView({ behavior: "smooth" }); }, [log]);

  const { source, pending, browseVideo, browseDestination } = useVideoPaths(setDest, async input => {
    setSrc(input?.path ?? "");
    setLog([]);
    setResult(null);
    setError("");
  });
  const field = source.field(src);
  const busy = pending || running;
  useToolStatus(busy, false);

  const targetBytes = Math.round((Number(size) || 0) * UNIT_BYTES[unit]);
  const canRun = !!field.value && targetBytes > 0 && !busy;

  const handleCompress = async (input?: Input) => {
    const path = input?.path ?? src;
    if (!canRun || !path) return;
    setRunning(true); setResult(null); setError("");
    setLog([`Target: ${formatSize(targetBytes)} — quality and resolution are picked automatically`]);
    try {
      const r = await queueManual<CompressResult>("compress_video", {
        args: { sourcePath: path, destPath: dest, format: fmt, targetSizeBytes: targetBytes },
      }, undefined, (_, id) => { currentJob.current = id; });
      setResult(r);
      setLog(p => [...p, `\n✓ Done: ${r.outputPath}`]);
    } catch (e) {
      setError(String(e));
      setLog(p => [...p, `\n✕ Error: ${e}`]);
    } finally { currentJob.current = ""; setRunning(false); }
  };

  return (
    <div className="wwk-twocol">
      <div className="wwk-panel">
        <div className="wwk-panel-scroll">
          <Presets tool="vcompress" disabled={busy} draft={{ fmt, size, unit }}
            apply={o => {
              setFmt(o.fmt);
              setSize(o.size);
              setUnit(o.unit);
              setResult(null);
              setError("");
            }} />
          <Section title="Source Video">
            <div className="wwk-field-row">
              <input className="wwk-input" {...field} disabled={busy} placeholder="Select a video file…" />
              <button className="wwk-btn" disabled={busy} onClick={browseVideo}>📁 Browse</button>
            </div>
          </Section>
          <Section title="Destination">
            <div className="wwk-field-row">
              <input className="wwk-input" value={dest} onChange={e => setDest(e.target.value)} placeholder="Same as source…" />
              <button className="wwk-btn" disabled={busy} onClick={browseDestination}>📁 Browse</button>
            </div>
          </Section>
          <Section title="Format">
            <PillSelector options={["mp4", "webm"].map(v => ({ value: v, label: v.toUpperCase() }))} value={fmt} onChange={setFmt} />
          </Section>
          <Section title="Target Size">
            <div className="wwk-field-row">
              <input className="wwk-input" type="number" min={1} value={size}
                onChange={e => setSize(e.target.value)} placeholder="e.g. 25" style={{ maxWidth: 120 }} />
              <PillSelector options={["MB", "GB"]} value={unit} onChange={setUnit} />
            </div>
            <div className="dim" style={{ fontSize: 11, marginTop: 6, lineHeight: 1.5 }}>
              Bitrate and resolution are chosen automatically so the output fits the target size (two-pass encode).
            </div>
          </Section>
          {result && (
            <Section title="Result">
              <div style={{ display: "grid", gap: 6, fontSize: 12 }}>
                <div className="row between"><span className="dim">Output size</span>
                  <span className="mono tnum" style={{ color: "var(--primary)" }}>{formatSize(result.outputSizeBytes)}</span></div>
                <div className="row between"><span className="dim">Target</span>
                  <span className="mono tnum">{formatSize(result.targetSizeBytes)}</span></div>
                <div className="row between"><span className="dim">Original</span>
                  <span className="mono tnum">{formatSize(result.inputSizeBytes)}</span></div>
                <div className="row between"><span className="dim">Video / audio bitrate</span>
                  <span className="mono tnum">{result.videoKbps} / {result.audioKbps} kbps</span></div>
                <div className="row between"><span className="dim">Resolution</span>
                  <span className="mono tnum">{result.resolution}</span></div>
              </div>
            </Section>
          )}
          {error && (
            <Section title="Error">
              <div style={{ fontSize: 12, color: "#e85d5d", lineHeight: 1.5 }}>{error}</div>
            </Section>
          )}
        </div>
        <div className="wwk-panel-pinned">
          {result && source.draftPath === undefined && <SendTo source="vcompress" paths={[result.outputPath]} />}
          <button className="wwk-btn primary block lg" disabled={!canRun}
            onMouseDown={source.keepFocus} onClick={() => source.run(handleCompress)}>
            🗜 {running ? "Compressing…" : "Compress"}
          </button>
        </div>
      </div>

      <div className="wwk-panel">
        <div style={{ flex: 1, padding: 22, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <div className="row between center" style={{ marginBottom: 12 }}>
            <div className="wwk-section-label"><span>FFmpeg Log</span></div>
            {running && <span className="row gap-1 center" style={{ fontSize: 11 }}><span className="wwk-dot active" /> live</span>}
          </div>
          <div className="wwk-log">
            {log.length === 0 ? "Output will appear here…" : log.join("\n")}
            <div ref={logEnd} />
          </div>
        </div>
      </div>
    </div>
  );
}
