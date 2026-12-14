import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "../invoke";
import { usePersistentState } from "../useSettings";
import { useDesktopEvent } from "./desktop";
import { useGuard, useWorkspace } from "./session";

interface UpdateInfo {
  available: boolean;
  latestVersion: string;
  downloadUrl: string;
  downloadBytes?: number;
  releaseUrl: string;
  releaseNotes: string;
}

interface Progress {
  stage: "download" | "verify" | "restart";
  downloaded: number;
  total?: number;
}

export function useUpdater() {
  const guard = useGuard();
  const { installing, setInstalling } = useWorkspace();
  const [auto, setAuto] = usePersistentState("cipherloom.updates.auto", true);
  const [info, setInfo] = useState<UpdateInfo>();
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<Date>();
  const [progress, setProgress] = useState<Progress>();
  const [error, setError] = useState("");
  const [canceling, setCanceling] = useState(false);
  const [canceled, setCanceled] = useState(false);
  const requested = useRef(false);
  const busy = useRef(false);
  useDesktopEvent<Progress>("update-progress", setProgress);

  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    requested.current = true;
    setChecking(true);
    setError("");
    setCanceled(false);
    try {
      const result = await invoke<UpdateInfo>("check_for_updates");
      if (!result) throw new Error("Update checks are available in the desktop app.");
      setInfo(result);
      setCheckedAt(new Date());
    } catch (e) {
      setInfo(undefined);
      setError(String(e));
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!auto) return;
    const timer = setTimeout(() => { if (!requested.current) void check(); }, 2000);
    return () => clearTimeout(timer);
  }, [auto, check]);

  async function install() {
    if (busy.current || !info?.downloadUrl) return;
    busy.current = true;
    if (!await guard("install")) { busy.current = false; return; }
    setInstalling(true);
    setError("");
    setCanceled(false);
    setProgress(undefined);
    try {
      await invoke("download_and_install_update", { url: info.downloadUrl });
      // Success exits the current process. Keep the workspace locked until then.
    } catch (e) {
      if (String(e) === "Download canceled.") setCanceled(true);
      else setError(String(e));
      setInstalling(false);
      setCanceling(false);
      busy.current = false;
    }
  }

  async function cancel() {
    setCanceling(true);
    try { await invoke("cancel_update_download"); }
    catch (e) { setCanceling(false); setError(String(e)); }
  }

  return { auto, setAuto, info, checking, checkedAt, installing, canceling, canceled, progress, error, check, install, cancel };
}
