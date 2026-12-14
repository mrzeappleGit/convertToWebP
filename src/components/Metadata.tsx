import { Presets } from "../automation/Presets";
import { useRef, useState } from "react";
import { invoke } from "../invoke";
import { metadataExtensions } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { pickFile, savePath, ToolPanel } from "./ToolPanel";

type Inspection = {
  extension?: string;
  orientation: number;
  groups: Record<string, string[]>;
};
type CleanReport = { path: string; removed: string[]; retained: string[] };

function Fields({ title, fields }: { title: string; fields: string[] }) {
  return <section>
    <h2>{title}</h2>
    {fields.length === 0 && <p className="tool-note">None</p>}
    {fields.map((field, i) => <p key={i} className="mono" style={{ userSelect: "text" }}>{field}</p>)}
  </section>;
}

export function Metadata() {
  const [source, setSource] = useState<Inspection & { path: string }>();
  const [saved, setSaved] = useState<CleanReport>();
  const [normalize, setNormalize] = useState(false);
  const [error, setError] = useState("");
  const [busy, track] = usePending();
  const generation = useRef(0);
  useToolStatus(busy, false);

  function reset() {
    setSaved(undefined);
    setError("");
    return ++generation.current;
  }

  const select = useInputLoader(async ({ path }) => {
    const job = reset();
    const result = await track(invoke<Inspection>("inspect_metadata", { path }));
    if (generation.current !== job) return;
    setSource({ ...result, path });
    setNormalize(false);
  });

  async function save() {
    if (!source?.extension) return;
    const job = generation.current;
    try {
      const name = source.path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "");
      const target = await track(savePath(name + "-clean." + source.extension, source.extension));
      if (!target || job !== generation.current) return;
      setSaved(undefined);
      setError("");
      const report = await track(invoke<CleanReport>("clean_photo", {
        path: source.path, target, allowReencode: normalize,
      }));
      if (generation.current === job) setSaved(report);
    } catch (e) {
      if (generation.current === job) {
        setSaved(undefined);
        setError(String(e));
      }
    }
  }

  return <ToolPanel
    presets={<Presets tool="metadata" disabled={busy || !source?.extension || source.orientation <= 1} draft={{ allowReencode: normalize }}
      apply={o => {
        reset();
        setNormalize(o.allowReencode);
      }} />}
    title="Metadata Inspector" busy={busy} error={error}
    description="Inspect an image up to 64 MiB, an audio file or a video. Save cleaned JPEG, PNG and WebP copies.">
    <section className="tool-section">
      <div className="tool-row">
        <button className="wwk-btn" disabled={busy}
          onClick={() => void select(() => pickFile("Open file", "Images, audio and video", metadataExtensions), "file", reset)}>
          Open file
        </button>
        {source && <span className="mono">{source.path}</span>}
      </div>
      {source && !source.extension && <p className="tool-note">Read-only inspection</p>}
      {source?.extension && <>
        <p className="tool-note">Faces, addresses and other visible details remain.
          Removing an ICC color profile can change the image’s appearance.</p>
        {source.orientation > 1 && <label>
          <input type="checkbox" checked={normalize} disabled={busy}
            onChange={e => { reset(); setNormalize(e.target.checked); }} />
          Apply orientation to pixels and remove the orientation tag. This re-encodes the image and may reduce quality.
        </label>}
        <div className="tool-row">
          <button className="wwk-btn primary" disabled={busy} onClick={save}>Save cleaned copy</button>
          {!normalize && <span className="tool-note">Lossless for pixel data · keeps visual orientation</span>}
        </div>
      </>}
    </section>
    {saved && <section className="tool-section">
      <SendTo source="metadata" paths={[saved.path]} />
      <div className="tool-grid">
        <Fields title="Removed" fields={saved.removed} />
        <Fields title="Retained" fields={saved.retained} />
      </div>
    </section>}
    {source && <section className="tool-section">
      <h2>Original file</h2>
      <div className="tool-grid">
        {Object.entries(source.groups).map(([title, fields]) => <Fields key={title} title={title} fields={fields} />)}
      </div>
    </section>}
  </ToolPanel>;
}
