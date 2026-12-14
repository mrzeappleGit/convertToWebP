import { Presets } from "../automation/Presets";
import { useEffect, useRef, useState } from "react";
import { invoke } from "../invoke";
import { audioFiles } from "../workspace/catalog";
import { inspect, useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { runCreative } from "./creativeJobs";
import { pickFile, pickFolder, ToolPanel } from "./ToolPanel";

const rates = {
  mp3: [96, 128, 160, 192, 256, 320],
  wav: [],
  flac: [],
  aac: [96, 128, 160, 192, 256],
  ogg: [96, 128, 160],
};
type Format = keyof typeof rates;
const formats = Object.keys(rates) as Format[];
type Source = { path: string; duration: number; sampleRate: number; layout: string; codec: string };
type Result = { progress?: number; saved?: string; message?: string };

async function read(path: string): Promise<Source> {
  if (!audioFiles.includes(path.split(".").pop()!.toLowerCase())) throw Error("Choose a supported audio file.");
  return { ...await invoke<Source>("audio_info", { path }), path };
}

const nameOf = (path: string) => path.split(/[\\/]/).pop()!;
const outputName = (path: string, format: Format) => nameOf(path).replace(/\.[^.]+$/, "." + format);

export function AudioConverter() {
  const [queue, setQueue] = useState<Source[]>([]);
  const [available, setAvailable] = useState<Format[]>([]);
  const [format, setFormat] = useState<Format>("mp3");
  const [sampleRate, setSampleRate] = useState(44100);
  const [channels, setChannels] = useState(2);
  const [bitrate, setBitrate] = useState(128);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState("");
  const [encoderError, setEncoderError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, track] = usePending();
  const [controller, setController] = useState<AbortController>();
  const revision = useRef(0);
  useToolStatus(busy, dirty);

  function selectFormat(next: Format) {
    setFormat(next);
    setBitrate(128);
  }

  useEffect(() => {
    let current = true;
    void invoke<Format[]>("audio_formats").then(list => {
      if (!current) return;
      if (!list?.length) { setEncoderError("No supported local audio encoders found."); return; }
      setAvailable(list);
      selectFormat(list[0]);
    }, reason => { if (current) setEncoderError(String(reason)); });
    return () => { current = false; };
  }, []);

  function clearOutput() {
    setError("");
    setResults([]);
  }

  function change(next = queue) {
    clearOutput();
    setQueue(next);
    setDirty(next.length > 0);
  }

  const open = useInputLoader(({ path }) => track((async () => {
    const token = ++revision.current;
    clearOutput();
    const source = await read(path);
    if (revision.current !== token) throw Error("A newer file was selected.");
    setQueue([source]);
    setDirty(false);
  })()));

  async function add() {
    const paths = await invoke<string[]>("pick_audio_files");
    if (!paths?.length) return;
    const token = ++revision.current;
    const next = [...queue];
    const errors: string[] = [];
    for (const path of new Set(paths)) {
      if (next.some(source => source.path === path)) continue;
      try {
        const input = await inspect(path, "file");
        if (input) next.push(await read(input.path));
      } catch (e) { errors.push(nameOf(path) + " — " + String(e)); }
    }
    if (revision.current !== token) return;
    if (next.length > queue.length) change(next);
    else if (errors.length) clearOutput();
    setError(errors.join(" · "));
  }

  async function run() {
    if (!queue.length || !available.includes(format) || busy) return;
    const folder = await pickFolder("Save converted audio in");
    if (!folder) return;
    clearOutput();
    const prefix = folder.replace(/[\\/]$/, "") + (folder.includes("\\") ? "\\" : "/");
    const settings = { format, channels, sampleRate, ...(rates[format].length ? { bitrate } : {}) };
    const task = new AbortController();
    setController(task);
    const outcomes: Result[] = [];
    function update(index: number, result: Result) {
      outcomes[index] = result;
      setResults([...outcomes]);
    }
    try {
      for (const [index, { path }] of queue.entries()) {
        if (task.signal.aborted) {
          setResults([...outcomes, ...queue.slice(index).map(() => ({ message: "Skipped" }))]);
          return;
        }
        const target = prefix + outputName(path, format);
        update(index, { progress: 0 });
        try {
          const saved = await runCreative<string>("convert_audio", { path, settings, target }, task.signal,
            progress => update(index, { progress }));
          update(index, { saved });
        } catch (e) {
          update(index, { message: task.signal.aborted ? "Canceled" : String(e) });
        }
      }
      if (outcomes.every(row => row.saved)) setDirty(false);
    } finally { setController(undefined); }
  }

  function start(action: () => Promise<void>) {
    void track(action()).catch(reason => { clearOutput(); setError(String(reason)); });
  }

  return <ToolPanel
    presets={<Presets tool="audioconvert" disabled={busy || !available.length} draft={{ format, sampleRate, channels, bitrate }}
      apply={o => {
        change();
        setFormat(o.format);
        setSampleRate(o.sampleRate);
        setChannels(o.channels);
        setBitrate(o.bitrate);
      }} />}
    title="Audio Converter" busy={busy} error={encoderError || error}
    description="Choose audio files, then run the batch to save new copies in one folder.">
    <div className="tool-row">
      <button className="wwk-btn" disabled={busy} onClick={() =>
        void open(() => pickFile("Open audio", "Audio", audioFiles), "file", clearOutput)}>Open audio</button>
      <button className="wwk-btn" disabled={busy} onClick={() => start(add)}>Add files</button>
      <span className="tool-note">{audioFiles.join(", ").toUpperCase()}</span>
    </div>
    <section className="tool-section">
      <div className="tool-row">
        <label className="tool-row">Format
          <select className="wwk-input" disabled={busy || !available.length} value={format}
            onChange={event => { change(); selectFormat(event.target.value as Format); }}>
            {formats.map(id => <option key={id} value={id} disabled={!available.includes(id)}>
              {id === "ogg" ? "Ogg Vorbis" : id.toUpperCase()}{available.length && !available.includes(id) ? " (unavailable)" : ""}
            </option>)}
          </select>
        </label>
        <label className="tool-row">Sample rate
          <select className="wwk-input" disabled={busy} value={sampleRate}
            onChange={event => { change(); setSampleRate(Number(event.target.value)); }}>
            <option value="44100">44.1 kHz</option>
            <option value="48000">48 kHz</option>
          </select>
        </label>
        <label className="tool-row">Channels
          <select className="wwk-input" disabled={busy} value={channels}
            onChange={event => { change(); setChannels(Number(event.target.value)); }}>
            <option value="1">Mono</option>
            <option value="2">Stereo</option>
          </select>
        </label>
        {!!rates[format].length && <label className="tool-row">Bitrate
          <select className="wwk-input" disabled={busy || !available.includes(format)} value={bitrate}
            onChange={event => { change(); setBitrate(Number(event.target.value)); }}>
            {rates[format].map(rate => <option key={rate} value={rate}>{rate} kbps</option>)}
          </select>
        </label>}
        <button className="wwk-btn primary" disabled={busy || !queue.length || !available.includes(format)}
          onClick={() => start(run)}>Run</button>
        {controller && <button className="wwk-btn" onClick={() => controller.abort()}>Cancel</button>}
      </div>
      {queue.map(({ path, duration, sampleRate, layout, codec }, index) => {
        const row = results[index];
        return <div className="tool-row" key={path}>
          <div style={{ flex: "1 1 200px", minWidth: 0 }}>
            <strong title={path}>{nameOf(path)}</strong>
            <p className="tool-note">{codec} · {sampleRate} Hz · {layout}{duration > 0 && " · " + duration.toFixed(2) + " s"}</p>
          </div>
          {row?.progress !== undefined
            ? <progress aria-label={nameOf(path)} value={row.progress} />
            : <span>{row?.message || row?.saved || "→ " + outputName(path, format)}</span>}
          <button className="wwk-btn" disabled={busy} aria-label={"Remove " + nameOf(path)}
            onClick={() => change(queue.filter(item => item.path !== path))}>Remove</button>
        </div>;
      })}
      {!busy && <SendTo source="audioconvert" paths={results.flatMap(row => row.saved ? [row.saved] : [])} />}
    </section>
  </ToolPanel>;
}
