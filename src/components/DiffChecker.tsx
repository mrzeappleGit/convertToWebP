import { Presets } from "../automation/Presets";
import { useEffect, useRef, useState } from "react";
import { invoke } from "../invoke";
import { diffExtensions } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { pickFile, savePath, ToolPanel } from "./ToolPanel";
import type { DiffRequest, DiffResult, DiffRow } from "./diff.worker";

const sides = ["left", "right"] as const;
type Side = typeof sides[number];
type Draft = { text: string; dirty: boolean; path?: string };
const empty: Draft = { text: "", dirty: false };

function Comparison({ rows }: { rows: DiffRow[] }) {
  const [current, setCurrent] = useState(0);
  const view = useRef<HTMLDivElement>(null);
  const changes: number[] = [];
  const counts = { changed: 0, added: 0, removed: 0 };
  rows.forEach(({ kind }, index) => {
    if (kind === "same") return;
    counts[kind]++;
    changes.push(index);
  });

  const target = changes[current];
  useEffect(() => {
    view.current?.children[target]?.scrollIntoView?.({ block: "nearest" });
  }, [target]);

  return (
    <>
      <div className="tool-row">
        <strong role="status">{changes.length
          ? counts.changed + " changed · " + counts.added + " added · " + counts.removed + " removed"
          : "No differences"}</strong>
        {changes.length > 0 && <>
          <button className="wwk-btn sm" disabled={!current} onClick={() => setCurrent(current - 1)}>Previous change</button>
          <span aria-live="polite">{current + 1} of {changes.length}</span>
          <button className="wwk-btn sm" disabled={current + 1 === changes.length}
            onClick={() => setCurrent(current + 1)}>Next change</button>
        </>}
      </div>
      <div ref={view} className="diff-view mono" role="region" aria-label="Line comparison" tabIndex={0}>
        {rows.map((row, index) => (
          <div key={index} className="tool-grid" aria-current={target === index ? "true" : undefined}>
            {sides.map(side => {
              const line = side === "left" ? row.leftLine : row.rightLine;
              const changed = row.kind !== "same" && line !== null;
              return (
                <div key={side} data-side={side} data-edit={changed}>
                  <span className="tool-note">{line !== null && <>
                    {side === "left" ? "L" : "R"}{line} {changed && (side === "left" ? "−" : "+")}
                  </>}</span>
                  <span>{row[side].map((part, k) => part.changed ? <mark key={k}>{part.text}</mark> : part.text)}</span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}

export function DiffChecker() {
  const [drafts, setDrafts] = useState({ left: empty, right: empty });
  const [ignoreSpace, setIgnoreSpace] = useState(false);
  const [rows, setRows] = useState<DiffRow[]>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<string>();
  const [pending, track] = usePending();
  const [working, setWorking] = useState(false);
  const job = useRef<Worker | null>(null);
  const slot = useRef<Side>("left");
  const revision = useRef(0);
  const busy = working || pending;
  useToolStatus(busy, drafts.left.dirty || drafts.right.dirty, () => drafts[slot.current].dirty);

  useEffect(() => () => {
    job.current?.terminate();
    job.current = null;
  }, []);

  function invalidate() {
    revision.current++;
    job.current?.terminate();
    job.current = null;
    setWorking(false);
    setRows(undefined);
    setError("");
    setSaved(undefined);
  }

  function update(side: Side, draft: Draft) {
    invalidate();
    setDrafts(previous => ({ ...previous, [side]: draft }));
  }

  const select = useInputLoader(async ({ path }) => {
    const side = slot.current;
    const current = revision.current;
    setSaved(undefined);
    const text = await track(invoke<string>("read_utf8", { path }));
    if (current !== revision.current) throw Error("The drafts changed while reading the file.");
    update(side, { text, path, dirty: false });
  });

  async function open(side: Side) {
    slot.current = side;
    try {
      await select(() => pickFile("Open " + side, "Text files", diffExtensions), "file", () => setSaved(undefined));
    } finally {
      slot.current = "left";
    }
  }

  async function save(side: Side) {
    const { path, text } = drafts[side];
    const ext = path?.split(".").pop()?.toLowerCase() ?? "txt";
    const current = revision.current;
    setError("");
    try {
      const target = await track(savePath(side + "-copy." + ext, ext));
      if (!target || revision.current !== current) return;
      setSaved(undefined);
      const actual = await track(invoke<string>("save_text", { path: target, content: text }));
      if (revision.current !== current) return;
      setSaved(actual);
      setDrafts(previous => ({ ...previous, [side]: { ...previous[side], dirty: false } }));
    } catch (error) {
      if (revision.current !== current) return;
      setSaved(undefined);
      setError(String(error));
    }
  }

  function compare() {
    invalidate();
    try {
      const worker = new Worker(new URL("./diff.worker.ts", import.meta.url), { type: "module" });
      job.current = worker;
      setWorking(true);
      function finish(result: DiffResult) {
        if (job.current !== worker) return;
        worker.terminate();
        job.current = null;
        setWorking(false);
        if ("error" in result) setError(result.error);
        else setRows(result.rows);
      }
      worker.onmessage = ({ data }: MessageEvent<DiffResult>) => finish(data);
      worker.onerror = worker.onmessageerror = () => finish({ error: "Could not compare these drafts." });
      worker.postMessage({ left: drafts.left.text, right: drafts.right.text, ignoreSpace } satisfies DiffRequest);
    } catch {
      invalidate();
      setError("Could not start Diff Checker.");
    }
  }

  return (
    <ToolPanel
      presets={<Presets tool="diff" disabled={busy} draft={{ ignoreSpace }}
        apply={o => {
          invalidate();
          setIgnoreSpace(o.ignoreSpace);
        }} />}
      title="Diff Checker" busy={busy} error={error}>
      <section className="tool-section">
        <div className="tool-grid">
          {sides.map(side => {
            const draft = drafts[side];
            return (
              <div key={side}>
                <div className="tool-row">
                  <button className="wwk-btn sm" disabled={busy} onClick={() => open(side)}>Open {side}</button>
                  <button className="wwk-btn sm" disabled={busy || (!draft.text && !draft.dirty)}
                    onClick={() => save(side)}>Save {side} copy</button>
                  {draft.path && <span className="tool-note" title={draft.path}>{draft.path.split(/[\\/]/).pop()}</span>}
                </div>
                <textarea className="wwk-textarea mono developer-textarea" rows={5} spellCheck={false}
                  aria-label={side === "left" ? "Left text" : "Right text"}
                  placeholder="Paste text or open a UTF-8 file (up to 1 MiB)" value={draft.text} readOnly={pending}
                  onChange={event => update(side, { ...draft, text: event.target.value, dirty: true })} />
              </div>
            );
          })}
        </div>
        <div className="tool-row">
          <button className="wwk-btn primary" disabled={busy || (!drafts.left.text && !drafts.right.text)}
            onClick={compare}>Compare</button>
          <button className="wwk-btn" disabled={pending} onClick={() => {
            invalidate();
            setDrafts({ left: drafts.right, right: drafts.left });
          }}>Swap sides</button>
          <label><input type="checkbox" checked={ignoreSpace} disabled={pending}
            onChange={event => { invalidate(); setIgnoreSpace(event.target.checked); }} /> Ignore whitespace</label>
        </div>
        {saved && <SendTo source="diff" paths={[saved]} />}
        {rows && <Comparison rows={rows} />}
      </section>
    </ToolPanel>
  );
}
