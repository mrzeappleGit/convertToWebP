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

const V_CODECS: Record<string, string[]> = { mp4: ["H.264", "H.265 (HEVC)"], webm: ["VP9"] };
const V_MAP: Record<string, string> = { "H.264": "libx264", "H.265 (HEVC)": "libx265", "VP9": "libvpx-vp9" };
const A_CODECS: Record<string, string[]> = { mp4: ["AAC", "Opus"], webm: ["Opus"] };
const A_MAP: Record<string, string> = { AAC: "aac", Opus: "libopus" };
const CRF_DEF: Record<string, number> = { "H.264": 23, "H.265 (HEVC)": 28, VP9: 31 };

export function VideoConverter() {
  const [src, setSrc] = usePersistentState("cipherloom.video.src", "");
  const [dest, setDest] = usePersistentState("cipherloom.video.dest", "");
  const [fmt, setFmt] = usePersistentState("cipherloom.video.fmt", "mp4");
  const [vc, setVc] = usePersistentState("cipherloom.video.vc", "H.264");
  const [ac, setAc] = usePersistentState("cipherloom.video.ac", "AAC");
  const [crf, setCrf] = usePersistentState("cipherloom.video.crf", 23);
  const [res, setRes] = usePersistentState("cipherloom.video.res", "original");
  const [converting, setConverting] = useState(false);
  const [output, setOutput] = useState("");
  const [progress, setProgress] = useState(0);
  const [log, setLog] = useState<string[]>([]);
  const logEnd = useRef<HTMLDivElement>(null);
  const audioChoices = A_CODECS[fmt] ?? A_CODECS.mp4;
  // Older versions offered AAC for WebM. Repair the saved choice before it can be used.
  if (!audioChoices.includes(ac)) setAc(audioChoices[0]);

  const currentJob = useRef("");
  useDesktopEvent<[string, string]>("ffmpeg-log", ([job, line]) => {
    if (currentJob.current === job) setLog(p => [...p, line]);
  });
  useDesktopEvent<[string, number]>("ffmpeg-log-progress", ([job, percent]) => {
    if (currentJob.current === job) setProgress(Math.round(percent));
  });
  useEffect(() => { logEnd.current?.scrollIntoView({ behavior: "smooth" }); }, [log]);

  const onFmtChange = (f: string) => {
    setFmt(f);
    const codecs = V_CODECS[f];
    setVc(codecs[0]);
    setCrf(CRF_DEF[codecs[0]] ?? 23);
    setAc(f === "webm" ? "Opus" : "AAC");
  };

  const { source, pending, browseVideo, browseDestination } = useVideoPaths(setDest, async input => {
    setSrc(input?.path ?? "");
    setOutput("");
    setLog([]);
    setProgress(0);
  });
  const field = source.field(src);
  const busy = pending || converting;
  useToolStatus(busy, false);

  const handleConvert = async (input?: Input) => {
    const path = input?.path ?? src;
    if (!path || busy) return;
    setConverting(true); setProgress(0); setLog(["Starting FFmpeg…"]);
    setOutput("");
    try {
      const r = await queueManual<string>("convert_video", {
        args: { sourcePath: path, destPath: dest, format: fmt, videoCodec: V_MAP[vc], audioCodec: A_MAP[ac], crf, resolution: res },
      }, undefined, (_, id) => { currentJob.current = id; });
      setProgress(100);
      setOutput(r);
      setLog(p => [...p, `\n✓ Done: ${r}`]);
    } catch (e) { setLog(p => [...p, `\n✕ Error: ${e}`]); }
    finally { currentJob.current = ""; setConverting(false); }
  };

  return (
    <div className="wwk-twocol">
      <div className="wwk-panel">
        <div className="wwk-panel-scroll">
          <Presets tool="video" disabled={busy} draft={{ fmt, vc, ac, crf, res }}
            apply={o => {
              setFmt(o.fmt);
              setVc(o.vc);
              setAc(o.ac);
              setCrf(o.crf);
              setRes(o.res);
              setOutput("");
              setProgress(0);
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
            <PillSelector options={["mp4", "webm"].map(v => ({ value: v, label: v.toUpperCase() }))} value={fmt} onChange={onFmtChange} />
          </Section>
          <Section title="Encoding">
            <div className="wwk-field">
              <span className="wwk-label">Video codec</span>
              <select className="wwk-input" style={{ cursor: "pointer" }} value={vc}
                onChange={e => { setVc(e.target.value); setCrf(CRF_DEF[e.target.value] ?? 23); }}>
                {(V_CODECS[fmt] ?? []).map(c => <option key={c}>{c}</option>)}
              </select>
            </div>
            <div className="wwk-field">
              <span className="wwk-label">Audio codec</span>
              <select className="wwk-input" style={{ cursor: "pointer" }} value={ac} onChange={e => setAc(e.target.value)}>
                {audioChoices.map(c => <option key={c}>{c}</option>)}
              </select>
            </div>
            <div className="wwk-field">
              <span className="wwk-label">Quality (CRF) — lower = better</span>
              <div className="wwk-slider-row">
                <input type="range" className="wwk-slider" min={0} max={51} value={crf} onChange={e => setCrf(Number(e.target.value))} />
                <span className="wwk-slider-val">{crf}</span>
              </div>
            </div>
            <div className="wwk-field">
              <span className="wwk-label">Resolution</span>
              <PillSelector options={["original","1080p","720p","480p"].map(v => ({ value: v.replace("p",""), label: v === "original" ? "Original" : v }))}
                value={res} onChange={setRes} />
            </div>
          </Section>
        </div>
        <div className="wwk-panel-pinned">
          <div className="row between center" style={{ marginBottom: 10, fontSize: 11.5 }}>
            <span className="dim">{converting ? "Converting…" : output ? "Done" : "Ready to convert"}</span>
            {progress > 0 && <span className="mono dim tnum">{progress}%</span>}
          </div>
          <div className="wwk-progress" style={{ marginBottom: 12 }} role="progressbar"
            aria-label="Conversion progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
            <div className="wwk-progress-fill" style={{ width: `${progress}%` }} />
          </div>
          {output && source.draftPath === undefined && <SendTo source="video" paths={[output]} />}
          <button className="wwk-btn primary block lg" disabled={busy || !field.value}
            onMouseDown={source.keepFocus} onClick={() => source.run(handleConvert)}>
            ▶ {converting ? "Converting…" : "Convert"}
          </button>
        </div>
      </div>

      <div className="wwk-panel">
        <div style={{ flex: 1, padding: 22, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <div className="row between center" style={{ marginBottom: 12 }}>
            <div className="wwk-section-label"><span>FFmpeg Log</span></div>
            {converting && <span className="row gap-1 center" style={{ fontSize: 11 }}><span className="wwk-dot active" /> live</span>}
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
