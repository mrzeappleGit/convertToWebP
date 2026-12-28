import { useRef, useState } from "react";
import { invoke } from "../invoke";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { pickFile, savePath, ToolPanel } from "./ToolPanel";

type Report = { count: number; path: string | null };

export function WordComments() {
  const [source, setSource] = useState<{ path: string; count: number }>();
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [busy, track] = usePending();
  const generation = useRef(0);
  useToolStatus(busy, false);

  function reset() {
    setSaved("");
    setError("");
    return ++generation.current;
  }

  const select = useInputLoader(async ({ path }) => {
    const job = reset();
    const { count } = await track(invoke<Report>("remove_comments", { path, target: null }));
    if (generation.current === job) setSource({ path, count });
  });

  async function save() {
    if (!source) return;
    const job = generation.current;
    try {
      const name = source.path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "");
      const target = await track(savePath(name + "-no-comments.docx", "docx"));
      if (!target || job !== generation.current) return;
      setSaved("");
      setError("");
      const report = await track(invoke<Report>("remove_comments", { path: source.path, target }));
      if (generation.current === job) setSaved(report.path!);
    } catch (e) {
      if (generation.current === job) setError(String(e));
    }
  }

  return <ToolPanel title="Word Comment Remover" busy={busy} error={error}
    description="Save a copy of a Word document (.docx, up to 64 MiB) without its comments and replies. Your original stays as it is.">
    <section className="tool-section">
      <div className="tool-row">
        <button className="wwk-btn" disabled={busy}
          onClick={() => void select(() => pickFile("Open Word document", "Word documents", ["docx"]), "file", reset)}>
          Open document
        </button>
        {source && <span className="mono">{source.path}</span>}
      </div>
      {source && <>
        <p>{source.count === 0 ? "No comments found."
          : `${source.count} ${source.count === 1 ? "comment" : "comments"} found, counting replies.`}</p>
        <p className="tool-note">Tracked changes stay in the document, with their authors’ names.</p>
        <div className="tool-row">
          <button className="wwk-btn primary" disabled={busy || source.count === 0} onClick={save}>Save copy without comments</button>
        </div>
      </>}
    </section>
    {saved && <section className="tool-section"><SendTo source="comments" paths={[saved]} /></section>}
  </ToolPanel>;
}
