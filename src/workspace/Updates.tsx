import type { useUpdater } from "./useUpdater";

const releases = "https://github.com/mrzeappleGit/convertToWebP/releases";
const size = (bytes: number) => (bytes / 1048576).toFixed(1) + " MB";

export function UpdatePanel({ updater, openUrl }: {
  updater: ReturnType<typeof useUpdater>;
  openUrl(url: string): void;
}) {
  const { auto, setAuto, info, checking, checkedAt, installing, canceling, canceled, progress, error, check, install, cancel } = updater;
  const stage = progress?.stage ?? "download";
  const total = progress?.total ?? info?.downloadBytes;
  const received = progress?.downloaded ?? 0;
  const percentage = total && progress ? Math.min(100, Math.floor(100 * received / total)) : undefined;
  const heading = checking ? "Checking for updates…" : info?.available ? "Update available · " + info.latestVersion
    : info ? "You’re up to date" : error ? "Couldn’t check for updates" : "Updates";
  return (
    <section className="update-panel" aria-label="Updates">
      <h3 role="status">{heading}</h3>
      {!checking && <>
        {info?.available && <>
          {info.downloadUrl
            ? <p>Signed Windows update{info.downloadBytes ? " · " + size(info.downloadBytes) : ""}. CipherLoom will restart after installation.</p>
            : <p>Download the build for your platform from the release page. Automatic installation requires a signed Windows build.</p>}
          {info.releaseNotes && <div className="update-notes" tabIndex={0} aria-label="Release notes">{info.releaseNotes}</div>}
        </>}
        {info && !info.available && checkedAt && <p>Last checked at {checkedAt.toLocaleTimeString()}</p>}
        {error && <p role="alert">{error}</p>}
        {canceled && <p role="status">Download canceled. Your current version is unchanged.</p>}
        {installing ? <div className="update-progress">
          <div role="status">{stage === "restart" ? "Restarting CipherLoom…" : stage === "verify" ? "Verifying signature…"
            : canceling ? "Canceling…" : !progress ? "Starting download…"
            : total ? `${percentage}% · ${size(received)} of ${size(total)}` : size(received) + " downloaded"}</div>
          <progress aria-label="Update progress" max={100} value={stage === "download" ? percentage : undefined} />
          {stage === "download" && <button className="wwk-btn sm" disabled={canceling} onClick={cancel}>Cancel download</button>}
        </div> : <div className="update-actions">
          {info?.available && info.downloadUrl &&
            <button className="wwk-btn primary sm" onClick={install}>{error || canceled ? "Retry install" : "Install Update"}</button>}
          <button className="wwk-btn sm" onClick={check}>{error && !info ? "Retry" : "Check again"}</button>
          <button className="release-link" onClick={() => openUrl(info?.releaseUrl || releases)}>Release page ↗</button>
        </div>}
      </>}
      <label><input type="checkbox" checked={auto} disabled={installing} onChange={e => setAuto(e.target.checked)} />
        Check for updates on startup</label>
    </section>
  );
}
