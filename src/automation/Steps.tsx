import { useEffect, useState } from "react";
import { pickFolder } from "../components/ToolPanel";
import { invoke } from "../invoke";
import { actions, applyPreset, checkModel, createNode, type Kind, type NodeSpec } from "./actions";
import { listKits, type BrandSnapshot } from "./brand";
import { linear, ordered, type Graph } from "./graph";
import { presetOptions, type Options, type ToolOptions } from "./options";
import { Presets } from "./Presets";

const inputStyle = { minWidth: 0, width: "100%", display: "block" };
const cell = { flex: "1 1 130px", minWidth: 0 };
const fields = (settings: Options, edit: (patch: Options) => void) => ({
  input(key: string, label: string, type = "text", min?: number, max?: number) {
    return <label style={cell}>{label}
      <input type={type} min={min} max={max} className="wwk-input" style={inputStyle}
        value={String(settings[key])} onChange={e => edit({ [key]: typeof settings[key] === "number" ?
          Number(e.target.value) : e.target.value })} />
    </label>;
  },
  select(key: string, label: string, items: (string | number)[]) {
    return <label style={cell}>{label}
      <select className="wwk-input" style={inputStyle} value={String(settings[key])}
        onChange={e => edit({ [key]: typeof settings[key] === "number" ? +e.target.value : e.target.value })}>
        {items.map(value => <option key={value} value={value}>{value || "Choose…"}</option>)}
      </select>
    </label>;
  },
  toggle(key: string, label: string) {
    return <label><input type="checkbox" checked={Boolean(settings[key])} onChange={e => edit({ [key]: e.target.checked })} /> {label}</label>;
  },
});

export function ModelStatus({ kind }: { kind: "background" | "captions" }) {
  const [message, setMessage] = useState("Checking the local model…");
  useEffect(() => {
    let current = true;
    void checkModel(kind).then(
      () => { if (current) setMessage("Model available offline."); },
      e => { if (current) setMessage(e instanceof Error ? e.message : String(e)); },
    );
    return () => { current = false; };
  }, [kind]);
  return <span className="tool-note" role="status">{message}</span>;
}

function WatermarkFields({ settings, edit }: { settings: NodeSpec<"watermark">["settings"]; edit(patch: Options): void }) {
  const [kits, setKits] = useState<BrandSnapshot[]>([]);
  const [fonts, setFonts] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let alive = true;
    Promise.all([listKits(), invoke<string[]>("installed_fonts")]).then(([list, installed]) => {
      if (alive) { setKits(list); setFonts(installed ?? []); setError(""); }
    }, e => { if (alive) setError(String(e)); });
    return () => { alive = false; };
  }, [refresh]);
  const { input, select, toggle } = fields(settings, edit);
  const kit = kits.find(k => k.id === settings.kitId);
  return <>
    {error && <p role="alert">{error}</p>}
    <div className="tool-row">
      <label style={cell}>Brand kit
        <select className="wwk-input" style={inputStyle} value={settings.kitId} onChange={e => {
          const selected = kits.find(k => k.id === e.target.value);
          edit({ kitId: e.target.value, useLogo: !!selected?.logo, color: selected?.colors[0] ?? settings.color,
            font: selected?.fonts[0]?.name ?? settings.font });
        }}>
          <option value="">No kit</option>
          {settings.kitId && !kit && <option value={settings.kitId}>Kit unavailable</option>}
          {kits.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
        </select>
      </label>
      <button className="wwk-btn sm" onClick={() => setRefresh(refresh + 1)}>Refresh assets</button>
      {toggle("useLogo", "Use kit logo")}
    </div>
    {settings.useLogo ? <p className="tool-note">{kit?.logo?.path ?? "Choose a kit with a logo."}</p> :
      <div className="tool-row">
        {input("text", "Watermark text")}
        {select("font", "Font", [...new Set(["", settings.font, ...fonts])])}
        {input("color", "Color", "color")}
      </div>}
    <div className="tool-row">
      {select("anchor", "Placement", ["topLeft", "top", "topRight", "left", "center", "right", "bottomLeft", "bottom", "bottomRight"])}
      {input("scale", "Width (%)", "number", 1, 100)}
      {input("opacity", "Opacity (%)", "number", 1, 100)}
      {input("marginX", "Horizontal margin (px)", "number", 0, 8192)}
      {input("marginY", "Vertical margin (px)", "number", 0, 8192)}
    </div>
  </>;
}

type Controls = { node: NodeSpec; change(node: NodeSpec): void; task(operation: () => Promise<void>): void };
export function StepSettings({ node, change, task }: Controls) {
  const edit = (patch: Options) => {
    if (node.kind === "convert" && patch.sizeMode) {
      const hidden = patch.sizeMode === "target" ? "quality" : "targetSize";
      try { presetOptions("converter", { [hidden]: node.settings[hidden] }); }
      catch { patch[hidden] = actions.convert.defaults[hidden]; }
    }
    if (node.kind === "condition" && patch.fact) {
      patch.operator = "=";
      patch.value = patch.fact === "type" ? actions.condition.defaults.value : "0";
    }
    if (node.kind === "video" && patch.fmt) {
      patch.vc = patch.fmt === "webm" ? "VP9" : "H.264";
      patch.ac = patch.fmt === "webm" ? "Opus" : "AAC";
    }
    if (node.kind === "video" && patch.vc) {
      patch.crf = patch.vc === "VP9" ? 31 : patch.vc === "H.265 (HEVC)" ? 28 : 23;
    }
    if (node.kind === "audio" && (patch.format === "ogg" && node.settings.bitrate > 160 ||
      patch.format === "aac" && node.settings.bitrate > 256)) patch.bitrate = 128;
    change({ ...node, settings: { ...node.settings, ...patch } } as NodeSpec);
  };
  const { input, select, toggle } = fields(node.settings, edit);
  switch (node.kind) {
    case "condition": return <div className="tool-row">
      {select("fact", "File fact", ["type", "bytes", "width", "height", "duration"])}
      {select("operator", "Comparison", node.settings.fact === "type" ? ["=", "!="] : ["=", "!=", "<", "<=", ">", ">="])}
      {input("value", "Value")}
    </div>;
    case "trim": return <div className="tool-row">{input("start", "Start (seconds)")}{input("end", "End (seconds)")}</div>;
    case "frame": return <div className="tool-row">
      {input("seconds", "Time (seconds)")}{select("format", "Format", ["png", "jpg"])}
    </div>;
    case "captions": return <div className="tool-row">
      {select("language", "Language (blank for auto)", ["", "en", "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "uk",
        "zh", "ja", "ko", "ar", "hi", "tr", "vi", "id", "sv"])}
      {select("format", "Format", ["srt", "vtt"])}
    </div>;
    case "video": return <div className="tool-row">
      {select("fmt", "Format", ["mp4", "webm"])}
      {select("vc", "Video codec", node.settings.fmt === "webm" ? ["VP9"] : ["H.264", "H.265 (HEVC)"])}
      {select("ac", "Audio codec", node.settings.fmt === "webm" ? ["Opus"] : ["AAC", "Opus"])}
      {input("crf", "CRF", "number", 0, 51)}
      {select("res", "Height (px)", ["original", "1080", "720", "480"])}
    </div>;
    case "audio": case "extract": {
      const { format } = node.settings;
      return <div className="tool-row">
        {select("format", "Format", node.kind === "audio" ? ["mp3", "wav", "flac", "aac", "ogg"] : ["mp3", "wav", "flac"])}
        {node.kind === "audio" && <>{select("sampleRate", "Sample rate (Hz)", [44100, 48000])}{select("channels", "Channels", [1, 2])}</>}
        {!["wav", "flac"].includes(format) && select("bitrate", "Bitrate (kbps)",
          [96, 128, 160, 192, 256, 320].filter(n => n <= (format === "ogg" ? 160 : format === "aac" ? 256 : 320)))}
      </div>;
    }
    case "fit": case "crop": case "resize": {
      const { width, height } = node.settings;
      return <div className="tool-row">
        {input("width", "Width (px)", "number", 1, 8192)}
        {input("height", "Height (px)", "number", 1, 8192)}
        <Presets step tool="social" draft={{ variants: [{ width: String(width), height: String(height),
          label: actions[node.kind].title, fit: node.kind === "fit", color: "#ffffff" }] }} apply={options => {
          const { variants } = options as ToolOptions<"social">;
          if (variants.length !== 1) throw Error("Choose a single size for this step.");
          edit({ width: +variants[0].width, height: +variants[0].height });
        }} />
        <span className="tool-note">Presets share one size with Social Media Resizer. This step uses dimensions only.</span>
      </div>;
    }
    case "background": return <div className="tool-row">{select("format", "Format", ["png", "webp"])}</div>;
    case "metadata": return toggle("allowReencode", "Allow re-encoding to apply orientation to pixels");
    case "svgopt": return <div className="tool-row">
      {input("precision", "Precision", "number", 0, 8)}{toggle("removeMetadata", "Remove metadata")}
    </div>;
    case "convert": return <div className="tool-row">
      {select("format", "Format", ["WebP", "PNG", "JPEG", "JPEGLI", "AVIF", "TIFF", "BMP", "GIF", "ICO"])}
      {select("sizeMode", "Size mode", ["quality", "target"])}
      {node.settings.sizeMode === "quality" ? input("quality", "Quality", "number", 0, 100) : <>
        {input("targetSize", "Target size", "number", 1, 1000000)}
        {select("targetUnit", "Unit", ["KB", "MB"])}
      </>}
    </div>;
    case "rename": return <div className="tool-row">
      {input("prefix", "Prefix")}{input("suffix", "Suffix")}
      {select("caseMode", "Case", ["original", "lowercase", "UPPERCASE", "Title Case"])}
      {toggle("slug", "Slug")}
    </div>;
    case "watermark": return <WatermarkFields settings={node.settings} edit={edit} />;
    case "export": return <div className="tool-row">
      {input("name", "Destination name")}{input("folder", "Destination folder")}
      <button className="wwk-btn" onClick={() => task(async () => {
        const folder = await pickFolder("Choose destination folder");
        if (folder) edit({ folder });
      })}>Browse</button>
    </div>;
    default: return null;
  }
}

type Props = { graph: Graph; change(graph: Graph): void; task: Controls["task"] };
export function Steps({ graph, change, task }: Props) {
  const [kind, setKind] = useState<Kind>("fit");
  const nodes = ordered(graph);
  const replace = (next: NodeSpec[]) => change(linear(next, graph));
  const last = nodes.length - 1;
  function move(index: number, offset: number) {
    const next = [...nodes];
    next.splice(index, 1);
    next.splice(index + offset, 0, nodes[index]);
    replace(next);
  }
  return <>
    <section className="tool-section">
      <div className="tool-row">
        <h2>Steps</h2>
        <select className="wwk-input" aria-label="Action" value={kind} onChange={e => setKind(e.target.value as Kind)}>
          {Object.entries(actions).filter(([key]) => !["input", "export", "skip", "condition"].includes(key))
            .map(([key, action]) => <option key={key} value={key}>{action.title}</option>)}
        </select>
        <button className="wwk-btn" disabled={nodes.length >= 100}
          onClick={() => replace([...nodes.slice(0, last), createNode(kind), nodes[last]])}>Add step</button>
      </div>
      <p className="tool-note">{actions[kind].hint}</p>
      {(kind === "background" || kind === "captions") && <ModelStatus key={kind} kind={kind} />}
      <details className="tool-note">
        <summary>Supported files and interactive tools</summary>
        JPEG, PNG, WebP, GIF, BMP and TIFF photos up to 8192 px per side, 16,777,216 pixels and 64 MiB.
        Image edits use the first frame. Optimize SVG accepts static SVGs only.
        Video inputs include MP4, WebM, AVI, MKV, MOV, FLV and WMV. Audio inputs include MP3, WAV, FLAC,
        AAC, M4A and OGG. Preview checks local encoders and clip times.
        Painting masks, choosing colors from the desktop and other interactive edits stay in their tools.
      </details>
    </section>
    {nodes.slice(1).map((node, i) => {
      const { title, hint, tool } = actions[node.kind];
      const changeNode = (updated: NodeSpec) => replace(nodes.map(n => n.id === node.id ? updated : n));
      return <section className="tool-section" key={node.id} aria-label={title + " " + (i + 1)}>
        <div className="tool-row">
          <h2 style={{ marginRight: "auto" }}>{i + 1} · {title}</h2>
          {tool && <Presets step tool={tool} draft={node.settings} apply={settings => changeNode(applyPreset(node, settings))} />}
          {i + 1 === last ?
            <select aria-label="End path" className="wwk-input" value={node.kind}
              onChange={e => changeNode({ ...createNode(e.target.value as "skip" | "export"), id: node.id })}>
              <option value="export">Export</option><option value="skip">Skip</option>
            </select> : <>
              <button className="wwk-btn sm" disabled={!i} onClick={() => move(i + 1, -1)}>Move up</button>
              <button className="wwk-btn sm" disabled={i + 2 === last} onClick={() => move(i + 1, 1)}>Move down</button>
              <button className="wwk-btn sm" onClick={() => replace(nodes.filter(n => n.id !== node.id))}>Remove</button>
            </>}
        </div>
        <p className="tool-note">{hint}</p>
        <StepSettings node={node} change={changeNode} task={task} />
      </section>;
    })}
  </>;
}
