import { invoke } from "../invoke";
import { videos, type Input } from "../workspace/catalog";
import { useSourcePath } from "../workspace/inputs";
import { usePending } from "../workspace/session";

export function useVideoPaths(setDest: (path: string) => void, load: (input: Input | null) => Promise<void>) {
  const source = useSourcePath(load);
  const [pending, track] = usePending();

  function browseVideo() {
    return source.select(() => invoke<string | null>("pick_file", {
      title: "Select video", filters: [{ name: "Video", extensions: videos }],
    }));
  }

  async function browseDestination() {
    const path = await track(invoke<string | null>("pick_folder", { title: "Output folder" }));
    if (path) setDest(path);
  }

  return { source, pending, browseVideo, browseDestination };
}
