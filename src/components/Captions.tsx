import { Presets } from "../automation/Presets";
import { BrandChoice } from "../automation/BrandKits";
import { checkBrand, type BrandFont, type BrandSnapshot } from "../automation/brand";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "../invoke";
import { captionFiles } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { useGuard, usePending, useTool, useToolStatus } from "../workspace/session";
import { runCreative } from "./creativeJobs";
import { cueError, timestamp, type CaptionStyle, type Cue } from "./cues";
import { pickFile, savePath, ToolPanel } from "./ToolPanel";

type Source = { path: string; duration: number; video: boolean; render: boolean };
type Preview = { url: string; start: number; video: boolean };
const languages = { en: "English", es: "Spanish", fr: "French", de: "German", it: "Italian", pt: "Portuguese",
  nl: "Dutch", pl: "Polish", ru: "Russian", uk: "Ukrainian", zh: "Chinese", ja: "Japanese", ko: "Korean",
  ar: "Arabic", hi: "Hindi", tr: "Turkish", vi: "Vietnamese", id: "Indonesian", sv: "Swedish" };
const pageSize = 10;

function Playback({ preview, cues, style, face }: { preview: Preview; cues: Cue[]; style: CaptionStyle; face?: BrandFont }) {
  const player = useRef<HTMLVideoElement>(null);
  const active = useTool()?.active;
  const [time, setTime] = useState(preview.start);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (active === false && player.current && !player.current.paused) player.current.pause();
  }, [active]);
  const cue = cues.find(c => c.start <= time && time < c.end);
  return <figure>
    <div style={{ position: "relative", background: "black", containerType: "inline-size" }}>
      <video controls playsInline ref={player} aria-label="Caption playback" src={preview.url}
        style={{ display: "block", width: "100%", height: preview.video ? "auto" : 120, maxHeight: "42vh" }}
        onError={() => setError(true)}
        onTimeUpdate={e => setTime(preview.start + Math.round(e.currentTarget.currentTime * 1000))} />
      <div aria-label="Current caption" style={{
        position: "absolute", insetInline: "4%", pointerEvents: "none", textAlign: "center",
        [style.position === "top" || !preview.video ? "top" : "bottom"]: style.position === "top" || !preview.video ? "6%" : "20%",
        color: style.color, fontFamily: '"' + (face?.family ?? style.font) + '", sans-serif', whiteSpace: "pre-line",
        fontStyle: face?.style, fontWeight: face?.weight,
        fontSize: "clamp(12px," + style.size / 6.4 + "cqw,32px)", textShadow: "0 1px 3px black, 0 0 3px black",
      }}>{cue?.text}</div>
    </div>
    <figcaption className="tool-note">Source time {timestamp(time)} · Style preview is approximate</figcaption>
    {error && <p role="alert">This system cannot play the preview. You can still edit and export.</p>}
  </figure>;
}

export function Captions() {
  const [source, setSource] = useState<Source>();
  const [language, setLanguage] = useState("");
  const [cues, setCues] = useState<Cue[]>([]);
  const [page, setPage] = useState(0);
  const [style, setStyle] = useState<CaptionStyle>({ font: "Arial", size: 24, color: "#ffffff", position: "bottom" });
  const [brand, setBrand] = useState<BrandSnapshot>();
  const face = brand?.fonts.find(face => face.name === style.font);
  const [fonts, setFonts] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [from, setFrom] = useState(0);
  const [cuesDirty, setCuesDirty] = useState(false);
  const [styleDirty, setStyleDirty] = useState(false);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [controller, setController] = useState<AbortController>();
  const [scan, setScan] = useState<AbortController>();
  const active = useTool()?.active;
  const [progress, setProgress] = useState(0);
  const [busy, track] = usePending();
  const guard = useGuard();
  const running = useRef(false);
  useToolStatus(busy, cuesDirty || styleDirty);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  function clear() {
    setSaved("");
    setError("");
  }

  async function load(path: string) {
    if (running.current) throw Error("A caption job is already running.");
    running.current = true;
    const task = new AbortController();
    setScan(task);
    try {
      const info = await runCreative<Source>("caption_info", { path }, task.signal, setProgress);
      task.signal.throwIfAborted();
      const options = info.render ? await invoke<string[]>("installed_fonts").catch(() => []) : [];
      task.signal.throwIfAborted();
      clear();
      setFonts(options.filter(name => name !== "Arial" && !name.includes(",")));
      setSource({ ...info, path, duration: Math.round(info.duration * 1000) });
      setCues([]);
      setPage(0);
      setPreview(undefined);
      setFrom(0);
      setCuesDirty(false);
      setStyleDirty(false);
    } catch (e) {
      task.signal.throwIfAborted();
      clear();
      throw e;
    } finally {
      running.current = false;
      setScan(undefined);
    }
  }

  const open = useInputLoader(({ path }) => track(load(path)));
  const invalid = cueError(cues, source?.duration ?? 0);
  const missingFont = style.font !== "Arial" && !fonts.includes(style.font);
  const blocked = !!invalid || busy || !cues.length;
  const first = page * pageSize;

  function edit(next: Cue[]) {
    clear();
    setCues(next);
    setCuesDirty(true);
    setPage(Math.min(page, Math.max(0, Math.ceil(next.length / pageSize) - 1)));
  }

  function changeStyle(change: Partial<CaptionStyle>) {
    clear();
    setStyle({ ...style, ...change });
    setStyleDirty(true);
  }

  async function work(operation: "transcribe" | "preview_captions" | "write_captions", start = from, format = "") {
    if (!source || busy || running.current) return;
    running.current = true;
    if (operation === "transcribe" && cuesDirty && !await guard("replace", "captions")) {
      running.current = false;
      return;
    }
    const task = new AbortController();
    const { path, video } = source;
    await track((async () => {
      try {
        const target = format ? await savePath("captions." + format, format) : null;
        if (format && !target) return;
        if (operation !== "preview_captions") clear();
        setError("");
        setController(task);
        setProgress(0);
        const run = <T,>(args: Record<string, unknown>) => runCreative<T>(operation, args, task.signal, setProgress);
        if (operation === "transcribe") {
          const result = await run<Cue[]>({ path, language: language || null });
          if (task.signal.aborted) return;
          if (!result.length) throw Error("No speech detected.");
          edit(result);
          setPage(0);
        } else if (operation === "preview_captions") {
          const bytes = await run<ArrayBuffer>({ path, start });
          if (task.signal.aborted) return;
          const blob = new Blob([bytes], { type: video ? "video/mp4" : "audio/wav" });
          setPreview({ start, video, url: URL.createObjectURL(blob) });
          setFrom(start);
        } else {
          if (format === "mp4" && brand) await checkBrand(brand);
          task.signal.throwIfAborted();
          const output = await run<string>({ source: path, cues, format, target, style: format === "mp4" ? style : null });
          setSaved(output);
          setCuesDirty(false);
          if (format === "mp4") setStyleDirty(false);
        }
      } catch (e) {
        setSaved("");
        setError(task.signal.aborted ? "Canceled." : String(e));
      } finally {
        running.current = false;
        setController(undefined);
      }
    })());
  }

  return <ToolPanel
    presets={<Presets tool="captions" disabled={busy} draft={{ language, ...style }}
      apply={o => {
        const { language, ...nextStyle } = o;
        setBrand(undefined);
        setLanguage(language);
        if (source?.render) changeStyle(nextStyle);
        else setStyle(nextStyle);
      }} />}
    title="Automatic Captions" busy={busy} error={error}
    description="Transcribe locally with Whisper Tiny from Menu → Optional models, or add cues by hand.">
    <div className="tool-row">
      <button className="wwk-btn" disabled={busy} onClick={() =>
        void open(() => pickFile("Open media", "Audio and video", captionFiles), "file", clear)}>Open media</button>
      {/* A workspace transfer makes the entire tool pane inert until inspection settles. */}
      {scan && active !== false && createPortal(
        <div className="tool-row" style={{ position: "fixed", bottom: 16, right: 16, zIndex: 10, padding: 12,
          background: "var(--surface)", color: "var(--text)", borderRadius: "var(--radius-md)", boxShadow: "var(--shadow-md)" }}>
          <span role="status">Checking media duration…</span>
          <progress aria-label="Checking media duration" />
          <button className="wwk-btn" onClick={() => scan.abort()}>Cancel</button>
        </div>, document.body)}
      <label>Language <select className="wwk-input" disabled={busy} value={language} onChange={e => setLanguage(e.target.value)}>
        <option value="">Auto-detect</option>
        {Object.entries(languages).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <button className="wwk-btn primary" disabled={busy || !source} onClick={() => void work("transcribe")}>Transcribe</button>
      {controller && <>
        <progress aria-label="Caption progress" value={progress} max={1} />
        <button className="wwk-btn" onClick={() => controller.abort()}>Cancel</button>
      </>}
    </div>
    {source && <div className="tool-grid">
      <section className="tool-section">
        <h2 title={source.path}>{source.path.split(/[\\/]/).pop()} · {timestamp(source.duration)}</h2>
        <div className="tool-row">
          <label>Preview from (ms) <input className="wwk-input" type="number" min={0} max={source.duration - 1}
            value={Number.isFinite(from) ? from : ""} onChange={e => setFrom(e.target.valueAsNumber)} disabled={busy} /></label>
          <button className="wwk-btn" disabled={busy || !Number.isInteger(from) || from < 0 || from >= source.duration}
            onClick={() => void work("preview_captions")}>Preview</button>
          {preview && preview.start + 30000 < source.duration && <button className="wwk-btn" disabled={busy}
            onClick={() => void work("preview_captions", preview.start + 30000)}>Next 30 s</button>}
        </div>
        {preview ? <Playback key={preview.url} preview={preview} cues={cues} style={style} face={face} />
          : <p className="tool-note">Load up to 30 seconds from any point to check timing.</p>}
        {source.render && <>
          <h2>MP4 style</h2>
          <div className="tool-row">
            <BrandChoice tool="captions" disabled={busy} apply={(kit, color, face) => {
              setBrand(kit);
              changeStyle({ color, font: face?.name ?? "Arial" });
            }} />
            {brand && <>
              <span>{brand.name}</span>
              <button className="wwk-btn sm" disabled={busy} onClick={() => {
                setBrand(undefined);
                changeStyle({ color: "#ffffff", font: "Arial" });
              }}>Clear kit</button>
            </>}
          </div>
          {missingFont && <p role="alert">Choose an installed font before exporting MP4.</p>}
          <div className="tool-row">
            <label>Position <select className="wwk-input" value={style.position} disabled={busy}
              onChange={e => changeStyle({ position: e.target.value === "top" ? "top" : "bottom" })}>
              <option value="bottom">Bottom</option><option value="top">Top</option>
            </select></label>
            <label>Color <input type="color" value={style.color} disabled={busy} onChange={e => changeStyle({ color: e.target.value })} /></label>
            <label>Size {style.size} <input type="range" min={12} max={48} value={style.size} disabled={busy}
              onChange={e => changeStyle({ size: Number(e.target.value) })} /></label>
          </div>
          <label>Font <select className="wwk-input" style={{ maxWidth: "100%" }} value={style.font} disabled={busy}
            onChange={e => changeStyle({ font: e.target.value })}>
            {missingFont && <option value={style.font} disabled>{style.font} (unavailable)</option>}
            <option>Arial</option>{fonts.map(font => <option key={font}>{font}</option>)}
          </select></label>
        </>}
        {source.video && !source.render && <p className="tool-note">Use SRT or VTT. MP4 needs FFmpeg with libass (ass filter), libx264 and AAC.</p>}
        <div className="tool-row">
          {["srt", "vtt", "mp4"].map(format => <button key={format} className="wwk-btn"
            disabled={blocked || (format === "mp4" && (!source.render || missingFont))}
            onClick={() => void work("write_captions", 0, format)}>Export {format.toUpperCase()}</button>)}
        </div>
        {saved && <SendTo source="captions" paths={[saved]} />}
      </section>
      <section className="tool-section">
        <div className="tool-row">
          <h2>{cues.length} cues</h2>
          <button className="wwk-btn" disabled={busy} onClick={() => {
            const start = Math.min(cues.at(-1)?.end || 0, Math.max(0, source.duration - 1000));
            edit([...cues, { start, end: Math.min(start + 2000, source.duration), text: "" }]);
            setPage(Math.floor(cues.length / pageSize));
          }}>Add cue</button>
          {cues.length > pageSize && <>
            <button className="wwk-btn" disabled={busy || !page} onClick={() => setPage(page - 1)}>Previous</button>
            <button className="wwk-btn" disabled={busy || first + pageSize >= cues.length} onClick={() => setPage(page + 1)}>Next</button>
          </>}
        </div>
        {invalid && <p role="alert">{invalid}</p>}
        <div style={{ overflowY: "auto", maxHeight: "60vh" }} key={page}>
          {cues.slice(first, first + pageSize).map((cue, n) => {
            const i = first + n;
            const update = (patch: Partial<Cue>) => edit(cues.map((c, index) => index === i ? { ...c, ...patch } : c));
            return <div key={i} style={{ marginBottom: 14 }}>
              <div className="tool-row">
                <strong>{i + 1}</strong>
                <button className="wwk-btn" disabled={busy || !Number.isInteger(cue.start) || cue.start < 0 || cue.start >= source.duration}
                  onClick={() => void work("preview_captions", cue.start)}>Preview cue {i + 1}</button>
                <button className="wwk-btn" disabled={busy} aria-label={"Delete cue " + (i + 1)}
                  onClick={() => edit(cues.filter((_, index) => index !== i))}>Delete</button>
              </div>
              <div className="tool-row">
                {(["start", "end"] as const).map(field => <label key={field} className="tool-note">
                  {field === "start" ? "Start " : "End "}{i + 1} (ms)
                  <input type="number" className="wwk-input" style={{ width: 108, display: "block" }} disabled={busy}
                    min={0} max={source.duration} value={Number.isFinite(cue[field]) ? cue[field] : ""}
                    onChange={e => update({ [field]: e.target.valueAsNumber })} />
                </label>)}
              </div>
              <textarea aria-label={"Cue " + (i + 1)} className="wwk-input" disabled={busy}
                style={{ width: "100%", height: "auto", marginTop: 6 }} value={cue.text} rows={2}
                onChange={e => update({ text: e.target.value })} />
            </div>;
          })}
        </div>
      </section>
    </div>}
  </ToolPanel>;
}
