import { Presets } from "../automation/Presets";
import { useLayoutEffect, useState } from "react";
import { invoke } from "../invoke";
import { SendTo } from "../workspace/SendTo";
import { MediaSource, useMediaSource } from "./MediaSource";
import { savePath, ToolPanel } from "./ToolPanel";

export function Thumbnail() {
  const [time, setTime] = useState("0");
  const [format, setFormat] = useState("png");
  const [frame, setFrame] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  function clearOutput() {
    setSaved("");
    setError("");
  }
  function changeTime(value: string) {
    clearOutput();
    setPreviewError("");
    setAttempt(n => n + 1);
    setFrame("");
    setTime(value);
  }
  const source = useMediaSource(clearOutput, () => {
    setTime("0");
    setPreviewError("");
  }, setFrame);
  const { path, info, busy, track } = source;
  const seconds = Number(time);
  const valid = !!info && time !== "" && seconds >= 0 && seconds <= info.duration;

  useLayoutEffect(() => {
    if (!path || !valid || frame) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void track(invoke<string>("preview_frame", { path, seconds })).then(
        result => { if (current) setFrame(result); },
        reason => { if (current) setPreviewError(String(reason)); },
      );
    }, 150);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [path, attempt, seconds, valid, frame, track]);

  async function save() {
    if (!path || !valid || !frame || busy || saving) return;
    setSaving(true);
    await track((async () => {
      try {
        const target = await savePath(`frame-${seconds}s.${format}`, format);
        if (!target) return;
        clearOutput();
        setSaved(await invoke<string>("save_frame", { path, seconds, format, target }));
      } catch (e) {
        setSaved("");
        setError(String(e));
      } finally {
        setSaving(false);
      }
    })());
  }

  return (
    <ToolPanel
      presets={<Presets tool="thumbnail" disabled={busy} draft={{ format }}
        apply={o => {
          setFormat(o.format);
          clearOutput();
        }} />}
      title="Thumbnail Generator" busy={busy} error={previewError || error}
      description="Scrub the video or enter a time in seconds. Save the frame at full resolution.">
      <section className="tool-section">
        <MediaSource {...source} />
        {info && <>
          <div className="thumbnail-preview">
            {frame && <img src={frame} alt="Selected video frame" />}
            {previewError && <button className="wwk-btn" disabled={busy}
              onClick={() => changeTime(time)}>Retry preview</button>}
          </div>
          <input aria-label="Video timeline" type="range" min="0" max={info.duration}
            step="0.001" value={valid ? seconds : 0} disabled={saving}
            onChange={event => changeTime(event.target.value)} />
          <div className="tool-row">
            <label className="tool-row">Time (seconds)
              <input className="wwk-input" type="number" step="any" min="0" max={info.duration}
                value={time} disabled={saving} onChange={event => changeTime(event.target.value)} />
            </label>
            <label className="tool-row">Format
              <select className="wwk-input" value={format} disabled={saving}
                onChange={event => { setFormat(event.target.value); clearOutput(); }}>
                <option value="png">PNG</option>
                <option value="jpg">JPEG</option>
              </select>
            </label>
            <button className="wwk-btn primary" disabled={busy || !valid || !frame} onClick={save}>Save frame</button>
          </div>
          {!valid && <p role="alert">Enter a time between 0 and {info.duration} seconds.</p>}
          {saved && <SendTo source="thumbnail" paths={[saved]} />}
        </>}
      </section>
    </ToolPanel>
  );
}
