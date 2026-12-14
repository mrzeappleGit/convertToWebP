import { useState, useSyncExternalStore } from "react";
import { ToolPanel } from "../components/ToolPanel";
import { SendTo } from "../workspace/SendTo";
import { useWorkspace } from "../workspace/session";
import { cancelRun, getQueue, pauseQueue, pendingLimit, retryFailed, subscribeQueue } from "./queue";

export function Queue() {
  const { paused, pending, runs } = useSyncExternalStore(subscribeQueue, getQueue);
  const { dispatch } = useWorkspace();
  const [error, setError] = useState("");
  function retry(id: string, job?: string) {
    setError("");
    void retryFailed(id, job).catch(e => setError(String(e)));
  }

  return <ToolPanel title="Processing queue" error={error}
    description="One operation runs at a time. Pausing lets the current step finish. Job details stay in this session.">
    <div className="tool-row">
      <button className="wwk-btn primary" onClick={() => pauseQueue(!paused)}>
        {paused ? "Resume queue" : "Pause queue"}
      </button>
      <span role="status">{paused && "Paused · "}{pending} / {pendingLimit} files pending</span>
    </div>
    {!runs.length && <p className="tool-note">Your exports and model jobs will appear here.</p>}
    {runs.map(({ id, label, jobs }) => {
      const active = jobs.some(j => ["Running", "Canceling", "Pending"].includes(j.state));
      const retryable = jobs.some(j => j.state === "Failed" && j.spec);
      const count = jobs.filter(j => j.state === "Completed").length;
      const skipped = jobs.filter(j => j.state === "Skipped").length;
      return <section className="tool-section" key={id} style={{ overflowWrap: "anywhere" }}>
        <div className="tool-row">
          <h2>{label}</h2>
          <span>{!active && count && count + skipped < jobs.length ? "Partially complete · " : ""}{count} / {jobs.length} completed
            {skipped > 0 && " · " + skipped + " skipped"}</span>
          {active && <button className="wwk-btn" onClick={() => void cancelRun(id)}>Cancel run</button>}
          {retryable && <button className="wwk-btn" onClick={() => retry(id)}>Retry failed</button>}
        </div>
        {jobs.map(job => <div key={job.id} style={{ minWidth: 0, paddingBlock: 4 }}>
          <div className="tool-row">
            <strong>{job.branch || job.path.split(/[\\/]/).pop()}</strong>
            <span>{job.state}{job.retried ? " · Retried" : ""}</span>
            {job.state === "Running" && <progress aria-label={job.path} max={1} value={job.progress} />}
            {job.state === "Failed" && job.spec && <button className="wwk-btn sm" onClick={() => retry(id, job.id)}>Retry</button>}
            {job.state === "Failed" && job.editorOnly && job.tool && <>
              <button className="wwk-btn sm" onClick={() => dispatch({ open: job.tool! })}>Retry in tool</button>
              <span>Check your input and start a fresh run in the editor.</span>
            </>}
          </div>
          <div className="tool-note">{job.paths.join(" + ")}{job.target && !job.output && job.state !== "Skipped" && " → " + job.target}</div>
          {job.error && <div>{job.error}</div>}
          {job.note && <div className="tool-note">{job.note}</div>}
          {job.output && (job.tool ? <SendTo source={job.tool} paths={[job.output]} /> : <div>{job.output}</div>)}
        </div>)}
      </section>;
    })}
  </ToolPanel>;
}
