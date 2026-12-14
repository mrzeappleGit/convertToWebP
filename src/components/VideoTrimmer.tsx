import { useLayoutEffect, useRef, useState } from "react";
import { invoke } from "../invoke";
import { videos } from "../workspace/catalog";
import { inspect, useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { queueManual } from "./creativeJobs";
import { pickFile, savePath, ToolPanel } from "./ToolPanel";

type Source = { duration: number; width: number; height: number; hasAudio: boolean };
type Clip = { path: string; start: number; end: number; source: Source };
const maxClips = 16;
const minMs = 34;
const seconds = (ms: number) => (ms / 1000).toFixed(3);

function dimensions({ width, height }: Source) {
  const ratio = Math.min(1, 4096 / Math.max(width, height));
  const even = (n: number) => Math.max(2, Math.floor(n * ratio / 2) * 2);
  return even(width) + " × " + even(height) + " px";
}

export function VideoTrimmer() {
  const [clips, setClips] = useState<Clip[]>([]);
  const [selected, setSelected] = useState(0);
  const [time, setTime] = useState(0);
  const [frame, setFrame] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, track] = usePending();
  const [dirty, setDirty] = useState(false);
  const [controller, setController] = useState<AbortController>();
  const [progress, setProgress] = useState(0);
  const revision = useRef(0);
  useToolStatus(busy, dirty);

  const clip = clips[selected];
  const path = clip?.path;
  const full = clips.length >= maxClips;
  const total = clips.reduce((sum, c) => sum + c.end - c.start, 0);
  const invalid = total > 86400000 || clips.some(c =>
    c.start < 0 || c.end - c.start < minMs || c.end > c.source.duration);
  const canStart = clip && clip.end - time >= minMs;
  const canEnd = clip && time - clip.start >= minMs;

  function clearOutput() {
    setSaved("");
    setError("");
  }

  function seek(ms: number, preview = "") {
    setTime(ms);
    setPreviewError("");
    setFrame(preview);
  }

  useLayoutEffect(() => {
    if (!path || frame) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void invoke<string>("preview_frame", { path, seconds: time / 1000 }).then(
        result => { if (current) setFrame(result); },
        reason => { if (current) setPreviewError(String(reason)); },
      );
    }, 130);
    return () => { current = false; window.clearTimeout(timer); };
  }, [path, time, frame]);

  function change(next: Clip[], index = selected) {
    setClips(next);
    setSelected(index);
    setDirty(next.length > 0);
    clearOutput();
  }

  async function load(path: string, append: boolean) {
    const token = ++revision.current;
    clearOutput();
    const info = await invoke<Source>("media_info", { path });
    const duration = Math.round(info.duration * 1000);
    if (duration < minMs) throw Error("Choose a video at least 34 ms long.");
    const preview = await invoke<string>("preview_frame", { path, seconds: 0 });
    if (token !== revision.current) throw Error("A newer video was selected.");
    const previous = append ? clips : [];
    const source = { ...info, duration };
    change([...previous, { path, start: 0, end: duration, source }], previous.length);
    setDirty(append);
    seek(0, preview);
  }

  const open = useInputLoader(({ path }) => track(load(path, false)));

  async function add() {
    const input = await inspect(() => pickFile("Add video", "Videos", videos), "file");
    if (!input) return;
    if (!videos.includes(input.path.split(".").pop()!.toLowerCase())) throw Error("Choose a supported video.");
    await load(input.path, true);
  }

  function edit(...ranges: Clip[]) {
    const next = clips.slice();
    next.splice(selected, 1, ...ranges);
    const index = Math.max(0, Math.min(next.length - 1, selected + ranges.length - 1));
    change(next, index);
    if (!ranges.length) seek(next[index]?.start ?? 0);
  }

  function move(index: number) {
    const next = clips.slice();
    next.splice(selected, 1);
    next.splice(index, 0, clip);
    change(next, index);
  }

  async function save() {
    if (busy || !clip || invalid) return;
    const target = await savePath("trimmed.mp4", "mp4");
    if (!target) return;
    clearOutput();
    const task = new AbortController();
    setController(task);
    setProgress(0);
    try {
      const ranges = clips.map(({ path, start, end }) => ({ path, start, end }));
      setSaved(await queueManual<string>("join_ranges", { clips: ranges, target }, task.signal, setProgress));
      setDirty(false);
    } catch (e) {
      setError(task.signal.aborted ? "Export canceled." : String(e));
    } finally {
      setController(undefined);
    }
  }

  function run(action: () => Promise<void>) {
    void track(action()).catch(reason => {
      setSaved("");
      setError(String(reason));
    });
  }

  return <ToolPanel title="Video Trimmer" busy={busy} error={error}
    description="Scrub the source and mark a range. Split or add videos to join them in order.">
    <div className="tool-row">
      <button className="wwk-btn" disabled={busy} onClick={() =>
        void open(() => pickFile("Open video", "Videos", videos), "file", clearOutput)}>Open video</button>
      {clip ? <button className="wwk-btn" disabled={busy || full} onClick={() => run(add)}>Add video</button>
        : <span className="tool-note">{videos.join(", ").toUpperCase()}</span>}
    </div>
    {clip && <div className="tool-grid">
      <section className="tool-section">
        <h2>Source {selected + 1} · {clip.source.width} × {clip.source.height} · {seconds(clip.source.duration)} s</h2>
        <div className="thumbnail-preview">
          {frame && <img src={frame} alt="Selected video frame" />}
          {previewError && <p role="alert">{previewError}</p>}
        </div>
        <input aria-label="Video timeline" type="range" min={0} max={clip.source.duration} step={1}
          value={time} aria-valuetext={seconds(time) + " seconds"} disabled={busy}
          onChange={event => seek(Number(event.target.value))} />
        <div className="tool-row">
          <label className="tool-row">Time (ms)
            <input className="wwk-input" type="number" min={0} max={clip.source.duration} disabled={busy}
              value={time} onChange={event => seek(Math.min(clip.source.duration, Math.max(0, Math.round(Number(event.target.value)))))} />
          </label>
          <span className="tool-note">{seconds(time)} s</span>
        </div>
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy || !canStart} onClick={() => edit({ ...clip, start: time })}>Mark in</button>
          <button className="wwk-btn" disabled={busy || !canEnd} onClick={() => edit({ ...clip, end: time })}>Mark out</button>
          <button className="wwk-btn" disabled={busy || full || !canStart || !canEnd}
            onClick={() => edit({ ...clip, end: time }, { ...clip, start: time })}>Split</button>
        </div>
        <p className="tool-note">Out marks the first excluded frame. Keep at least {minMs} ms per clip.</p>
      </section>
      <section className="tool-section">
        <h2>Export order · {clips.length} / {maxClips}</h2>
        {clips.map((c, index) => <button key={index} className={"wwk-btn" + (index === selected ? " primary" : "")}
          title={c.path} aria-pressed={index === selected} disabled={busy}
          style={{ display: "block", textAlign: "left", whiteSpace: "normal", height: "auto", padding: 8 }}
          onClick={() => { setSelected(index); seek(c.start); }}>
          {index + 1}. {c.path.split(/[\\/]/).pop()} · {seconds(c.start)} – {seconds(c.end)} s{!c.source.hasAudio && " · Silent"}
        </button>)}
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy || !selected} onClick={() => move(selected - 1)}>Move earlier</button>
          <button className="wwk-btn" disabled={busy || selected === clips.length - 1} onClick={() => move(selected + 1)}>Move later</button>
          <button className="wwk-btn" disabled={busy} onClick={() => edit()}>Delete clip</button>
        </div>
      </section>
    </div>}
    {invalid && <p role="alert">Check clip ranges and keep the joined duration within 24 hours.</p>}
    <div className="tool-row">
      <button className="wwk-btn primary" disabled={busy || !clip || invalid} onClick={() => run(save)}>Export MP4</button>
      {clip && <span className="tool-note">{dimensions(clips[0].source)} · 30 fps · {seconds(total)} s · H.264 + AAC</span>}
      {controller && <>
        <progress aria-label="Export progress" value={progress} max={1} />
        <button className="wwk-btn" onClick={() => controller.abort()}>Cancel</button>
      </>}
    </div>
    {saved && <SendTo source="trim" paths={[saved]} />}
  </ToolPanel>;
}
