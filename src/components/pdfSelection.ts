export const maxPages = 2000;
export const maxFiles = 100;

export function splitPages<T>(selected: T[], ranges: string) {
  if (!selected.length) return [];
  if (ranges.length > 4096) return [];
  if (!ranges.trim()) return selected.length <= maxPages ? [selected] : [];
  const parts = ranges.split(",", maxFiles + 1);
  if (parts.length > maxFiles) return [];
  const spans: [number, number][] = [];
  let total = 0;
  for (const range of parts) {
    const match = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(range);
    if (!match) return [];
    const start = Number(match[1]), end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > selected.length) return [];
    total += end - start + 1;
    if (total > maxPages) return [];
    spans.push([start - 1, end]);
  }
  return spans.map(([start, end]) => selected.slice(start, end));
}
