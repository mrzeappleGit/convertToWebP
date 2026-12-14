import { Presets } from "../automation/Presets";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useToolStatus } from "../workspace/session";
import { channels, parseHex } from "./colors";
import { copyText, ToolPanel } from "./ToolPanel";
import "../styles/color-tools.css";

type Stop = { id: number; hex: string; position: string; opacity: string };
type Draft = { kind: "linear" | "radial"; angle: string; stops: Stop[]; nextId: number };
const defaults: Draft = {
  kind: "linear", angle: "120", nextId: 3,
  stops: [
    { id: 1, hex: "#405de6", position: "0", opacity: "100" },
    { id: 2, hex: "#d74389", position: "100", opacity: "100" },
  ],
};

function validNumber(value: string, max: number) {
  const number = Number(value);
  return value.trim() !== "" && Number.isFinite(number) && number >= 0 && number <= max;
}

function validate(draft: Draft) {
  const errors: string[] = [];
  if (draft.kind === "linear" && !validNumber(draft.angle, 360)) errors.push("Angle must be between 0 and 360°.");
  draft.stops.forEach((stop, index) => {
    const label = `Stop ${index + 1}`;
    if (!parseHex(stop.hex)) errors.push(`${label} needs a 3- or 6-digit HEX color.`);
    if (!validNumber(stop.position, 100)) errors.push(`${label} position must be between 0 and 100%.`);
    if (!validNumber(stop.opacity, 100)) errors.push(`${label} opacity must be between 0 and 100%.`);
  });
  return errors.join(" ");
}

function stopsCss(stops: Stop[]) {
  return [...stops].sort((a, b) => Number(a.position) - Number(b.position))
    .map(stop => `rgb(${channels(parseHex(stop.hex)!).join(" ")} / ${Number(stop.opacity)}%) ${Number(stop.position)}%`)
    .join(", ");
}

function gradientCss(draft: Draft, stops: string) {
  return draft.kind === "linear"
    ? `linear-gradient(${Number(draft.angle)}deg, ${stops})`
    : `radial-gradient(circle at center, ${stops})`;
}

export function Gradient() {
  const [state, setState] = useState({ draft: defaults, preview: defaults, revision: 0 });
  const [copiedRevision, setCopiedRevision] = useState<number>();
  const [selectedStop, setSelectedStop] = useState<number>();
  const handles = useRef(new Map<number, HTMLButtonElement>());
  const [copyError, setCopyError] = useState<{ revision: number; message: string }>();
  const [copying, setCopying] = useState(false);
  useToolStatus(copying, state.revision !== (copiedRevision ?? 0));

  const { draft, preview } = state;
  const validation = validate(draft);
  const stops = stopsCss(preview.stops);
  const background = gradientCss(preview, stops);
  const css = `background: ${background};`;

  function update(edit: (draft: Draft) => Draft) {
    setState(current => {
      const draft = edit(current.draft);
      return { draft, preview: validate(draft) ? current.preview : draft, revision: current.revision + 1 };
    });
  }

  function changeStop(id: number, key: "hex" | "position" | "opacity", value: string) {
    update(draft => ({ ...draft, stops: draft.stops.map(stop => stop.id === id ? { ...stop, [key]: value } : stop) }));
  }

  function positionOf(stop: Stop) {
    return validNumber(stop.position, 100) ? Number(stop.position)
      : Number(preview.stops.find(item => item.id === stop.id)?.position ?? 50);
  }

  function addStop() {
    update(draft => {
      const positions = [0, ...draft.stops.map(positionOf), 100].sort((a, b) => a - b);
      let gap = 0;
      let position = 50;
      for (let i = 1; i < positions.length; i++) {
        const distance = positions[i] - positions[i - 1];
        if (distance > gap) {
          gap = distance;
          position = positions[i - 1] + distance / 2;
        }
      }
      return {
        ...draft, nextId: draft.nextId + 1,
        stops: [...draft.stops, { id: draft.nextId, hex: "#7c56cc", position: String(position), opacity: "100" }],
      };
    });
  }

  function keyboardMove(event: KeyboardEvent<HTMLButtonElement>, stop: Stop) {
    const current = positionOf(stop);
    const values: Record<string, number> = {
      ArrowLeft: current - 1, ArrowDown: current - 1, ArrowRight: current + 1, ArrowUp: current + 1,
      PageDown: current - 10, PageUp: current + 10, Home: 0, End: 100,
    };
    if (!Object.hasOwn(values, event.key)) return;
    event.preventDefault();
    changeStop(stop.id, "position", String(Math.min(100, Math.max(0, values[event.key]))));
  }

  function pointerMove(event: PointerEvent<HTMLButtonElement>, stop: Stop) {
    const handle = event.currentTarget;
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const { left, width } = handle.parentElement!.getBoundingClientRect();
    if (!width) return;
    const percentage = Math.round((event.clientX - left) / width * 100);
    changeStop(stop.id, "position", String(Math.min(100, Math.max(0, percentage))));
  }

  async function copy() {
    if (validation || copying) return;
    const { revision } = state;
    setCopying(true);
    setCopyError(undefined);
    try {
      await copyText(css);
      setCopiedRevision(revision);
    } catch (error) {
      setCopyError({ revision, message: error instanceof Error ? error.message : "Could not copy CSS." });
    } finally {
      setCopying(false);
    }
  }

  return (
    <ToolPanel
      presets={<Presets tool="gradient" disabled={copying} draft={draft}
        apply={o => {
          setSelectedStop(undefined);
          update(() => ({ ...o, nextId: o.stops.length + 1,
            stops: o.stops.map((stop, i) => ({ ...stop, id: i + 1 })) }));
        }} />}
      title="CSS Gradient Generator"
      error={validation || (copyError?.revision === state.revision ? copyError.message : undefined)}>
      <div className="gradient-preview color-checkerboard" role="img" aria-label={validation ? "Last valid gradient preview" : "Gradient preview"}>
        <div style={{ backgroundImage: background }} />
      </div>
      <div className="gradient-track color-checkerboard">
        <div className="gradient-track-fill" style={{ backgroundImage: `linear-gradient(90deg, ${stops})` }} />
        {draft.stops.map((stop, index) => (
          <button key={stop.id} type="button" className="gradient-handle" role="slider"
            ref={element => {
              if (element) handles.current.set(stop.id, element);
              else handles.current.delete(stop.id);
            }}
            data-selected={stop.id === selectedStop}
            aria-label={`Stop ${index + 1} position handle`} aria-valuemin={0} aria-valuemax={100}
            aria-valuenow={positionOf(stop)} aria-valuetext={`${positionOf(stop)}%`}
            style={{ left: `${positionOf(stop)}%`, backgroundColor: parseHex(stop.hex) ?? undefined }}
            onFocus={() => setSelectedStop(stop.id)}
            onPointerDown={event => {
              if (event.button === 0) {
                setSelectedStop(stop.id);
                event.currentTarget.setPointerCapture(event.pointerId);
              }
            }}
            onPointerMove={event => pointerMove(event, stop)}
            onKeyDown={event => keyboardMove(event, stop)} />
        ))}
      </div>
      <section className="tool-section gradient-controls" aria-label="Gradient settings">
        <div className="color-toolbar">
          <div className="tool-row">
            <label>Type
              <select value={draft.kind} onChange={event => {
                const kind = event.target.value as Draft["kind"];
                update(draft => ({ ...draft, kind }));
              }}>
                <option value="linear">Linear</option>
                <option value="radial">Centered radial</option>
              </select>
            </label>
            {draft.kind === "linear" && <label>Angle (°)
              <input type="number" min="0" max="360" step="any" value={draft.angle}
                aria-invalid={!validNumber(draft.angle, 360)} onChange={event => {
                  const angle = event.target.value;
                  update(draft => ({ ...draft, angle }));
                }} />
            </label>}
          </div>
          <button className="wwk-btn" type="button" disabled={draft.stops.length >= 8} onClick={addStop}>Add stop</button>
        </div>
        {draft.stops.map((stop, index) => {
          const label = `Stop ${index + 1}`;
          return (
            <fieldset className="gradient-stop" key={stop.id}>
              <legend>{label}</legend>
              <div className="color-field">
                <input type="color" aria-label={`Pick stop ${index + 1} color`}
                  value={parseHex(stop.hex) ?? parseHex(preview.stops.find(item => item.id === stop.id)?.hex ?? "") ?? "#000000"}
                  onChange={event => changeStop(stop.id, "hex", event.target.value)} />
                <label>HEX
                  <input className="color-hex" aria-label={`${label} HEX`} type="text" spellCheck={false} value={stop.hex}
                    aria-invalid={!parseHex(stop.hex)} onChange={event => changeStop(stop.id, "hex", event.target.value)} />
                </label>
              </div>
              <label>Position (%)
                <input aria-label={`${label} position (%)`} type="number" min="0" max="100" step="any"
                  aria-invalid={!validNumber(stop.position, 100)} value={stop.position}
                  onChange={event => changeStop(stop.id, "position", event.target.value)} />
              </label>
              <label>Opacity (%)
                <input aria-label={`${label} opacity (%)`} type="number" min="0" max="100" step="any"
                  aria-invalid={!validNumber(stop.opacity, 100)} value={stop.opacity}
                  onChange={event => changeStop(stop.id, "opacity", event.target.value)} />
              </label>
              <div className="tool-row gradient-stop-actions">
                <button className="wwk-btn" type="button" aria-label={`Select handle for stop ${index + 1}`}
                  onClick={() => handles.current.get(stop.id)?.focus()}>Select handle</button>
                <button className="wwk-btn" type="button" aria-label={`Remove stop ${index + 1}`} disabled={draft.stops.length <= 2}
                  onClick={() => update(draft => ({ ...draft, stops: draft.stops.filter(item => item.id !== stop.id) }))}>Remove</button>
              </div>
            </fieldset>
          );
        })}
      </section>
      <section className="tool-section" aria-label="CSS output">
        <div className="color-toolbar">
          <h2>CSS background</h2>
          <button className="wwk-btn" type="button" disabled={!!validation || copying} onClick={copy}>Copy CSS</button>
        </div>
        <pre className="gradient-code" aria-label="CSS background">{css}</pre>
        {copiedRevision === state.revision && !copyError && !copying && <p role="status">CSS copied.</p>}
      </section>
    </ToolPanel>
  );
}
