import { useContext, useLayoutEffect, useState } from "react";
import { ColorTransfer } from "../workspace/colorTransfer";
import { useToolStatus } from "../workspace/session";
import { parseHex, ratio } from "./colors";
import { copyText, ToolPanel } from "./ToolPanel";
import "../styles/color-tools.css";

type Pair = { text: string; background: string };
const defaults: Pair = { text: "#14213d", background: "#fff3d8" };
const fields = [{ key: "text", label: "Text" }, { key: "background", label: "Background" }] as const;
const checks = [
  { label: "AA regular", minimum: 4.5 },
  { label: "AA large", minimum: 3 },
  { label: "AAA regular", minimum: 7 },
  { label: "AAA large", minimum: 4.5 },
];

export function Contrast() {
  const [state, setState] = useState({ draft: defaults, preview: defaults, revision: 0 });
  const [copying, setCopying] = useState(false);
  const [feedback, setFeedback] = useState<{ revision: number; error?: string }>();
  const colors = useContext(ColorTransfer);
  useToolStatus(copying, state.draft.text !== defaults.text || state.draft.background !== defaults.background);
  useLayoutEffect(() => colors?.register(hex => update(draft => ({ ...draft, text: hex }))), [colors]);

  const invalid = fields.filter(({ key }) => !parseHex(state.draft[key]));
  const validation = invalid.length
    ? `Enter a 3- or 6-digit HEX color for ${invalid.map(({ label }) => `${label} HEX`).join(" and ")}.`
    : undefined;
  const { text, background } = state.preview;
  const contrast = ratio(text, background);
  const results = checks.map(({ label, minimum }) => ({ label, minimum, passes: contrast >= minimum }));
  const rounded = contrast.toFixed(2);
  const roundedUpToThreshold = results.some(({ minimum, passes }) => !passes && Number(rounded) === minimum);
  const ratioLabel = `${roundedUpToThreshold ? "< " : ""}${rounded}:1`;
  const currentFeedback = feedback?.revision === state.revision ? feedback : undefined;

  function update(edit: (draft: Pair) => Pair) {
    setState(current => {
      const draft = edit(current.draft);
      const text = parseHex(draft.text);
      const background = parseHex(draft.background);
      return { draft, preview: text && background ? { text, background } : current.preview, revision: current.revision + 1 };
    });
  }

  async function copy() {
    if (validation || copying) return;
    const { revision } = state;
    setCopying(true);
    setFeedback(undefined);
    try {
      await copyText([
        "WCAG 2.2 color-pair check", `Text ${text}`, `Background ${background}`, `Contrast ${ratioLabel}`,
        ...results.map(({ label, minimum, passes }) => `${label}: ${passes ? "Pass" : "Fail"} (${minimum}:1 minimum)`),
      ].join("\n"));
      setFeedback({ revision });
    } catch (error) {
      setFeedback({ revision, error: error instanceof Error ? error.message : "Could not copy results." });
    } finally {
      setCopying(false);
    }
  }

  return (
    <ToolPanel title="Contrast Checker" description="WCAG 2.2 color-pair check" error={validation || currentFeedback?.error}>
      <div className="contrast-layout">
        <section className="contrast-preview" aria-label="Text preview" style={{ color: text, backgroundColor: background }}>
          <p className="contrast-sample-large">Good design starts with readable type.</p>
          <p>Regular text shows how your color pair reads at everyday sizes.</p>
        </section>
        <section className="tool-section contrast-controls" aria-label="Color pair">
          {fields.map(({ key, label }) => (
            <div className="color-field" key={key}>
              <input type="color" aria-label={`Pick ${label.toLowerCase()} color`}
                value={parseHex(state.draft[key]) ?? state.preview[key]}
                onChange={event => {
                  const value = event.target.value;
                  update(draft => ({ ...draft, [key]: value }));
                }} />
              <label>{label} HEX
                <input className="color-hex" type="text" value={state.draft[key]} spellCheck={false}
                  aria-invalid={!parseHex(state.draft[key])}
                  onChange={event => {
                    const value = event.target.value;
                    update(draft => ({ ...draft, [key]: value }));
                  }} />
              </label>
            </div>
          ))}
          <button className="wwk-btn" type="button"
            onClick={() => update(draft => ({ text: draft.background, background: draft.text }))}>Swap colors</button>
        </section>
      </div>
      <section className="tool-section" aria-label="Contrast results">
        <div className="color-toolbar">
          <div className="contrast-ratio"><strong>{ratioLabel}</strong><span className="tool-note">Contrast ratio</span></div>
          <button className="wwk-btn" type="button" onClick={copy} disabled={!!validation || copying}>Copy results</button>
        </div>
        {validation && <p className="tool-note">Showing the last valid color pair.</p>}
        <ul className="contrast-checks" aria-label="WCAG checks">
          {results.map(({ label, minimum, passes }) => (
            <li key={label} data-pass={passes}>
              <strong>{label}: {passes ? "Pass" : "Fail"}</strong>
              <span>{minimum}:1 minimum</span>
            </li>
          ))}
        </ul>
        <p className="tool-note">Large text is at least 18 pt (24 CSS px) or 14 pt (about 18.7 CSS px) when bold. Checks use the unrounded ratio.</p>
        {currentFeedback && !currentFeedback.error && <p role="status">Results copied.</p>}
      </section>
    </ToolPanel>
  );
}
