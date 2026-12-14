import { Presets } from "../automation/Presets";
import { useState } from "react";
import { queueManual } from "./creativeJobs";
import { SendTo } from "../workspace/SendTo";
import { MediaSource, useMediaSource } from "./MediaSource";
import { savePath, ToolPanel } from "./ToolPanel";

export function Audio() {
  const [format, setFormat] = useState("mp3");
  const [bitrate, setBitrate] = useState(192);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");

  function clearOutput() {
    setSaved("");
    setError("");
  }
  const source = useMediaSource(clearOutput, () => {
    setFormat("mp3");
    setBitrate(192);
  });
  const { path, info, busy, track } = source;

  async function save() {
    if (!path || !info?.hasAudio || busy) return;
    await track((async () => {
      try {
        const target = await savePath(`audio.${format}`, format);
        if (!target) return;
        clearOutput();
        setSaved(await queueManual<string>("extract_audio", { path, format, bitrate, target }));
      } catch (e) {
        setSaved("");
        setError(String(e));
      }
    })());
  }

  return (
    <ToolPanel
      presets={<Presets tool="audio" disabled={busy || !info} draft={{ format, bitrate }}
        apply={o => {
          setFormat(o.format);
          setBitrate(o.bitrate);
          clearOutput();
        }} />}
      title="Audio Extractor" busy={busy} error={error}
      description="Save the full first audio track from a video.">
      <section className="tool-section">
        <MediaSource {...source} />
        {info && <>
          {!info.hasAudio && <p role="alert">This video has no audio track. Choose another video to extract sound.</p>}
          <div className="tool-row">
            <label className="tool-row">Format
              <select className="wwk-input" disabled={busy} value={format}
                onChange={event => { setFormat(event.target.value); clearOutput(); }}>
                <option value="mp3">MP3</option>
                <option value="wav">WAV</option>
                <option value="flac">FLAC</option>
              </select>
            </label>
            {format === "mp3" && <label className="tool-row">Bitrate
              <select className="wwk-input" disabled={busy} value={bitrate}
                onChange={event => { setBitrate(Number(event.target.value)); clearOutput(); }}>
                {[96, 128, 160, 192, 256, 320].map(rate => <option key={rate} value={rate}>{rate} kbps</option>)}
              </select>
            </label>}
            <button className="wwk-btn primary" disabled={busy || !info.hasAudio} onClick={save}>Extract audio</button>
          </div>
          {saved && <SendTo source="audio" paths={[saved]} />}
        </>}
      </section>
    </ToolPanel>
  );
}
