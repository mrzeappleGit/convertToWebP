import { useEffect, useState } from "react";
import { invoke } from "../invoke";
import { Modal } from "../workspace/SessionProvider";
import { useWorkspace } from "../workspace/session";
import { runCreative } from "./creativeJobs";
import licenses from "../assets/Model-licenses.txt?raw";

export interface ModelStatus {
  id: string;
  name: string;
  purpose: string;
  source: string;
  license: string;
  url: string;
  file: string;
  bytes: number;
  sha256: string;
  installed: boolean;
  corrupt: boolean;
}

type Action = "download" | "import" | "remove";
type Failure = { message: string; action?: Action };

function ModelRow({ id, disabled, setBusy }: { id: string; disabled: boolean; setBusy: (value: boolean) => void }) {
  const [info, setInfo] = useState<ModelStatus>();
  const [failure, setFailure] = useState<Failure>();
  const [controller, setController] = useState<AbortController>();
  const [progress, setProgress] = useState(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    invoke<ModelStatus>("model_status", { id }).then(
      result => {
        if (!active) return;
        if (result) setInfo(result);
        else setFailure({ message: "Open the desktop app to manage models." });
      },
      err => { if (active) setFailure({ message: String(err) }); },
    );
    return () => { active = false; };
  }, [id, attempt]);

  async function act(action: Action) {
    if (!info || disabled) return;
    setBusy(true);
    setFailure(undefined);
    const abort = new AbortController();
    try {
      if (action === "remove") {
        await invoke("remove_model", { id });
        setInfo({ ...info, installed: false, corrupt: false });
        return;
      }
      const localPath = action === "import" ? await invoke<string | null>("pick_file", {
        title: "Import " + info.file, filters: [{ name: info.name, extensions: [info.file.split(".").pop()] }],
      }) : null;
      if (action === "import" && !localPath) return;
      setProgress(0);
      setController(abort);
      setInfo(await runCreative<ModelStatus>("install_model", { id, localPath }, abort.signal, setProgress));
    } catch (err) {
      setFailure({ message: abort.signal.aborted ? "Canceled" : String(err), action });
    } finally {
      setController(undefined);
      setBusy(false);
    }
  }

  return (
    <section aria-label={info?.name ?? id} style={{ borderTop: "1px solid var(--border)", padding: "12px 0" }}>
      {info ? <>
        <strong>{info.name}</strong> · {info.installed ? "Verified" : info.corrupt ? "Verification failed" : "Not installed"}
        <div>{info.purpose}</div>
        <details style={{ margin: "4px 0 8px", overflowWrap: "anywhere" }}>
          <summary style={{ cursor: "pointer" }}>{info.source} · {info.license} · {(info.bytes / 1e6).toFixed(1)} MB</summary>
          <div style={{ userSelect: "text" }}>{info.url}<br />SHA-256 {info.sha256}</div>
        </details>
        <div className="row gap-2 center">
          {controller ? <>
            <progress aria-label="Installing model" value={progress} max={1} />
            {Math.round(progress * 100)}%
            <button className="wwk-btn sm" onClick={() => controller.abort()}>Cancel</button>
          </> : <>
            {!info.installed && <>
              <button className="wwk-btn primary sm" disabled={disabled} onClick={() => act("download")}>Download</button>
              <button className="wwk-btn sm" disabled={disabled} onClick={() => act("import")}>Import file</button>
            </>}
            {(info.installed || info.corrupt) &&
              <button className="wwk-btn sm" disabled={disabled} onClick={() => act("remove")}>Remove</button>}
          </>}
        </div>
      </> : !failure && "Checking local model…"}
      {failure && <div role="alert" style={{ overflowWrap: "anywhere", marginTop: 6 }}>
        {failure.message}{" "}
        <button className="wwk-btn sm" disabled={disabled} onClick={() => {
          if (failure.action) void act(failure.action);
          else { setFailure(undefined); setAttempt(n => n + 1); }
        }}>Retry</button>
      </div>}
    </section>
  );
}

export default function ModelManager({ onClose }: { onClose: () => void }) {
  const { installing, setInstalling } = useWorkspace();
  return (
    <Modal className="model-manager" aria-label="Optional models" onDismiss={() => { if (!installing) onClose(); }}
      style={{ width: 540, maxHeight: "calc(100vh - 32px)", display: "flex", flexDirection: "column" }}>
      <div className="wwk-dialog-head">
        <strong>Optional models</strong>
        <button className="wwk-iconbtn" aria-label="Close optional models" disabled={installing} onClick={onClose}>×</button>
      </div>
      <div className="wwk-dialog-body" style={{ overflowY: "auto", fontSize: 13, lineHeight: 1.5, paddingBlock: 12 }}>
        <p style={{ margin: "0 0 12px" }}>Download or import a matching file. Models are verified before use and run offline on your CPU. Your files stay on this device.</p>
        {["background", "speech"].map(id =>
          <ModelRow key={id} id={id} disabled={installing} setBusy={setInstalling} />)}
        <details>
          <summary style={{ cursor: "pointer" }}>Model and runtime licenses</summary>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text" }}>{licenses}</pre>
        </details>
      </div>
      <div className="wwk-dialog-foot">
        <button className="wwk-btn" disabled={installing} onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
