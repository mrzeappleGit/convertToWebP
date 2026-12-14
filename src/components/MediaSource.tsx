import { useState } from "react";
import { invoke } from "../invoke";
import { videos } from "../workspace/catalog";
import { useInputLoader } from "../workspace/inputs";
import { usePending, useToolStatus } from "../workspace/session";
import { pickFile } from "./ToolPanel";

type MediaInfo = { duration: number; width: number; height: number; hasAudio: boolean };

// eslint-disable-next-line react-refresh/only-export-components -- shared by lazy video tools
export function useMediaSource(
  clearOutput: () => void,
  onLoad: (info: MediaInfo) => void,
  onFirstFrame?: (frame: string) => void,
) {
  const [source, setSource] = useState<{ path: string; info: MediaInfo }>();
  const [busy, track] = usePending();
  useToolStatus(busy, false);

  const select = useInputLoader(async ({ path }) => {
    clearOutput();
    await track((async () => {
      const info = await invoke<MediaInfo>("media_info", { path });
      if (onFirstFrame) {
        const frame = await invoke<string>("preview_frame", { path, seconds: 0 });
        onFirstFrame(frame);
      }
      onLoad(info);
      setSource({ path, info });
    })());
  });
  function browse() {
    return select(() => pickFile("Open a video", "Videos", videos), "file", clearOutput);
  }
  return { ...source, busy, track, browse };
}

export function MediaSource({ path, info, busy, browse }: ReturnType<typeof useMediaSource>) {
  return <div className="tool-row">
    <button className="wwk-btn" disabled={busy} onClick={browse}>Open video</button>
    {info && path
      ? <span className="tool-note" title={path}>
          {path.split(/[\\/]/).pop()} · {info.width} × {info.height} px · {info.duration.toFixed(2)} s
        </span>
      : <span className="tool-note">{videos.join(", ").toUpperCase()}</span>}
  </div>;
}
