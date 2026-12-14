export type DiffRequest = { left: string; right: string; ignoreSpace: boolean };
export type DiffResult = { rows: DiffRow[] } | { error: string };
type Span = { text: string; changed: boolean };
export type DiffRow = {
  kind: "same" | "changed" | "added" | "removed";
  leftLine: number | null;
  rightLine: number | null;
  left: Span[];
  right: Span[];
};

function lines(text: string) {
  if (text.length > 1048576 || new TextEncoder().encode(text).length > 1048576) {
    throw Error("Use up to 1 MiB per draft.");
  }
  const result = text ? text.split(/\r\n?|\n/, 5001) : [];
  if (result.length > 5000) throw Error("Use up to 5,000 lines per draft.");
  return result;
}

// Longest common subsequence, restricted to the unmatched middle. The sentinel
// lets the caller pair up any remaining lines after the last real match.
function* matches(a: string[], b: string[], budget: { cells: number }, inline = false): Generator<[number, number]> {
  let start = 0;
  while (start < a.length && a[start] === b[start]) {
    yield [start, start];
    start++;
  }
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const width = endB - start + 1;
  const cells = (endA - start + 1) * width;
  if (start < endA && start < endB) {
    if (cells > budget.cells) {
      // Long inline edits can still highlight the entire changed middle.
      if (!inline) throw Error("Too many differing lines. Try smaller sections.");
    } else {
      budget.cells -= cells;
      const lengths = new Uint16Array(cells);
      for (let i = endA - 1; i >= start; i--) {
        for (let j = endB - 1; j >= start; j--) {
          const k = (i - start) * width + j - start;
          lengths[k] = a[i] === b[j] ? 1 + lengths[k + width + 1] : Math.max(lengths[k + width], lengths[k + 1]);
        }
      }
      let i = start, j = start;
      while (i < endA && j < endB) {
        const k = (i - start) * width + j - start;
        if (a[i] === b[j]) yield [i++, j++];
        else if (lengths[k + width] >= lengths[k + 1]) i++;
        else j++;
      }
    }
  }
  while (endA < a.length) yield [endA++, endB++];
  yield [a.length, b.length];
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const whitespace = /^\s+$/;

function withoutWhitespace(text: string) {
  if (!/\s/.test(text)) return text;
  if (/^\p{ASCII}+$/u.test(text)) return text.replace(/\s+/g, "");
  // A space can be the base of a combining mark. Keep that cluster intact
  // both when aligning lines and when highlighting individual edits.
  let key = "";
  for (const { segment } of graphemes.segment(text)) {
    if (!whitespace.test(segment)) key += segment;
  }
  return key;
}

function highlight(row: DiffRow, ignoreSpace: boolean, budget: { cells: number; spans: number }) {
  const left = row.left[0].text, right = row.right[0].text;
  // Keep the whole line highlighted if a finer diff would flood the UI with marks.
  row.left[0].changed = row.right[0].changed = true;
  if (left.length + right.length > 8192 || budget.spans <= 0) return;
  function split(text: string) {
    return Array.from(graphemes.segment(text), g => g.segment);
  }
  const a = split(left), b = split(right);
  function indices(chars: string[]) {
    return chars.map((_, i) => i).filter(i => !ignoreSpace || !whitespace.test(chars[i]));
  }
  const ai = indices(a), bi = indices(b);
  const editsA = new Set(ai), editsB = new Set(bi);
  for (const [i, j] of matches(ai.map(k => a[k]), bi.map(k => b[k]), budget, true)) {
    editsA.delete(ai[i]);
    editsB.delete(bi[j]);
  }
  function spans(chars: string[], edits: Set<number>) {
    const result: Span[] = [];
    chars.forEach((text, i) => {
      const last = result.at(-1);
      const changed = edits.has(i);
      if (last?.changed === changed) last.text += text;
      else result.push({ text, changed });
    });
    return result;
  }
  const leftSpans = spans(a, editsA), rightSpans = spans(b, editsB);
  budget.spans -= leftSpans.length + rightSpans.length;
  if (budget.spans >= 0) {
    row.left = leftSpans;
    row.right = rightSpans;
  }
}

export function compareText(left: string, right: string, ignoreSpace: boolean): DiffRow[] {
  const a = lines(left), b = lines(right);
  const keys = (values: string[]) => ignoreSpace ? values.map(withoutWhitespace) : values;
  const rows: DiffRow[] = [];
  const inlineBudget = { cells: 4000000, spans: 20000 };
  let i = 0, j = 0;
  function append(kind: DiffRow["kind"]) {
    const row: DiffRow = {
      kind,
      leftLine: kind === "added" ? null : i + 1,
      rightLine: kind === "removed" ? null : j + 1,
      left: kind === "added" ? [] : [{ text: a[i++], changed: false }],
      right: kind === "removed" ? [] : [{ text: b[j++], changed: false }],
    };
    if (kind === "changed") highlight(row, ignoreSpace, inlineBudget);
    rows.push(row);
  }
  for (const [x, y] of matches(keys(a), keys(b), { cells: 4000000 })) {
    while (i < x && j < y) append("changed");
    while (i < x) append("removed");
    while (j < y) append("added");
    if (x < a.length) append("same");
  }
  return rows;
}

if (typeof document === "undefined" && typeof self !== "undefined") {
  self.onmessage = ({ data }: MessageEvent<DiffRequest>) => {
    try {
      self.postMessage({ rows: compareText(data.left, data.right, data.ignoreSpace) });
    } catch (error) {
      self.postMessage({ error: String(error) });
    }
  };
}
