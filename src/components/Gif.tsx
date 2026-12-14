import { queueManual } from "./creativeJobs";
import { Presets } from "../automation/Presets";
import { useEffect, useState } from "react";
import { invoke } from "../invoke";
import { SendTo } from "../workspace/SendTo";
import { MediaSource, useMediaSource } from "./MediaSource";
import { savePath, ToolPanel } from "./ToolPanel";

const defaults = { start: "0", end: "5", width: "480", fps: "12", colors: "256" };

export function Gif() {
  const [options, setOptions] = useState(defaults);
  const [saved, setSaved] = useState("");
  const [preview, setPreview] = useState<{ url: string; bytes: number }>();
  const [error, setError] = useState("");
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview.url);
  }, [preview]);

  function clearOutput() {
    setSaved("");
    setPreview(undefined);
    setError("");
  }
  const source = useMediaSource(clearOutput, info => {
    setOptions({ ...defaults, end: String(Math.min(5, info.duration)), width: String(Math.min(480, info.width)) });
  }, () => undefined); // Decode a frame before committing the source and recording recents.
  const { path, info, busy, track } = source;
  const start = Number(options.start), end = Number(options.end), width = Number(options.width);
  const fps = Number(options.fps), colors = Number(options.colors);
  const height = info ? Math.round(width * info.height / info.width) : 0;
  const frames = Math.max(1, Math.round((end - start) * fps));
  const invalid = !info || !options.start || start < 0 || end <= start || end > info.duration
    ? `Choose a start before the end, both between 0 and ${info?.duration} seconds.`
    : !Number.isInteger(width) || width < 1 || width > 4096 || height < 1 || height > 4096
      ? "Each GIF dimension must be a whole number between 1 and 4096 pixels."
      : frames > 6000 || frames * width * height > 64_000_000
        ? "Keep the GIF within 6,000 frames and 64 million total pixels. Shorten the clip or reduce the width or frame rate." : "";

  function change(key: keyof typeof defaults, value: string) {
    setOptions({ ...options, [key]: value });
    clearOutput();
  }

  async function save() {
    if (!path || invalid || busy) return;
    await track((async () => {
      try {
        const target = await savePath("animation.gif", "gif");
        if (!target) return;
        clearOutput();
        const file = await queueManual<string>("export_gif", { path, start, end, width, fps, colors, target });
        setSaved(file);
        try {
          const bytes = await invoke<ArrayBuffer>("gif_preview", { path: file });
          setPreview({ url: URL.createObjectURL(new Blob([bytes], { type: "image/gif" })), bytes: bytes.byteLength });
        } catch (e) {
          setError(`Saved, but preview failed. ${e}`);
        }
      } catch (e) {
        clearOutput();
        setError(String(e));
      }
    })());
  }

  return (
    <ToolPanel
      presets={<Presets tool="gif" disabled={busy || !info} draft={options}
        apply={o => {
          setOptions({ ...options, ...o });
          clearOutput();
        }} />}
      title="Video to GIF" busy={busy} error={error}
      description="Choose a clip to save as a looping, silent animation.">
      <section className="tool-section">
        <MediaSource {...source} />
        {info && <>
          <div className="tool-row">
            {(["start", "end", "width"] as const).map(key => (
              <label className="tool-row" key={key}>
                {{ start: "Start (s)", end: "End (s)", width: "Width (px)" }[key]}
                <input className="wwk-input" type="number" style={{ width: 100 }}
                  min={key === "width" ? 1 : 0} max={key === "width" ? 4096 : info.duration}
                  step={key === "width" ? 1 : "any"} value={options[key]} disabled={busy}
                  onChange={event => change(key, event.target.value)} />
              </label>
            ))}
          </div>
          <div className="tool-row">
            <label className="tool-row">Frame rate
              <select className="wwk-input" disabled={busy} value={options.fps} onChange={event => change("fps", event.target.value)}>
                {[5, 8, 10, 12, 15, 20, 24, 25, 30].map(rate => <option key={rate} value={rate}>{rate} fps</option>)}
              </select>
            </label>
            <label className="tool-row">Colors
              <select className="wwk-input" disabled={busy} value={options.colors} onChange={event => change("colors", event.target.value)}>
                {[16, 32, 64, 128, 256].map(count => <option key={count}>{count}</option>)}
              </select>
            </label>
            <button className="wwk-btn primary" disabled={busy || !!invalid} onClick={save}>Save GIF</button>
          </div>
          {invalid ? <p role="alert">{invalid}</p> :
            <p className="tool-note">{width} × {height} px · {(end - start).toFixed(2)} s{preview && ` · ${preview.bytes.toLocaleString()} bytes`}</p>}
          {saved && <SendTo source="gif" paths={[saved]} />}
          {preview && <div className="thumbnail-preview"><img src={preview.url} alt="Saved GIF animation" /></div>}
        </>}
      </section>
    </ToolPanel>
  );
}
