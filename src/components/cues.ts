export type Cue = { start: number; end: number; text: string };
export type CaptionStyle = { font: string; size: number; color: string; position: "top" | "bottom" };

export function timestamp(ms: number, format: "srt" | "vtt" = "vtt") {
  const parts = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60];
  return parts.map(n => String(n).padStart(2, "0")).join(":")
    + (format === "srt" ? "," : ".") + String(ms % 1000).padStart(3, "0");
}

export function cueError(cues: Cue[], duration: number): string {
  for (let i = 0; i < cues.length; i++) {
    const { start, end, text } = cues[i];
    if (!text.trim() || text.includes("\0")) return "Enter text for cue " + (i + 1) + ".";
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > duration)
      return "Check cue " + (i + 1) + ". Enter whole milliseconds within the source, start before end.";
    if (i && start < cues[i - 1].end) return "Cue " + (i + 1) + " overlaps or precedes the previous cue.";
  }
  return "";
}
