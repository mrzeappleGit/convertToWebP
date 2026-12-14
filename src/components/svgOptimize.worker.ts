import { SaxesParser } from "saxes";

type Options = { precision: number; removeMetadata: boolean };
export type SvgRequest = { xml: string; options?: Options };
export type SvgResult = { svg: string; beforeBytes: number; afterBytes: number };
export type SvgResponse = SvgResult | { error: string };

const namespace = "http://www.w3.org/2000/svg";
const elements = new Set((
  "svg g defs symbol use title desc metadata path rect circle ellipse line polyline polygon " +
  "linearGradient radialGradient stop clipPath mask pattern marker text textPath tspan"
).split(" "));
const properties = new Set((
  "fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray " +
  "stroke-dashoffset stroke-miterlimit stroke-opacity color opacity stop-color stop-opacity clip-rule clip-path " +
  "mask marker-start marker-mid marker-end display visibility overflow vector-effect paint-order " +
  "shape-rendering text-rendering font-family font-size font-weight font-style text-anchor text-decoration " +
  "dominant-baseline alignment-baseline letter-spacing word-spacing white-space"
).split(" "));
const attributes = new Set((
  "id class version viewBox preserveAspectRatio role aria-label aria-labelledby aria-describedby aria-hidden " +
  "focusable xml:space xml:lang d points pathLength x y x1 y1 x2 y2 dx dy r rx ry cx cy fx fy fr width height " +
  "offset gradientUnits spreadMethod clipPathUnits maskUnits maskContentUnits patternUnits patternContentUnits " +
  "markerUnits markerWidth markerHeight orient refX refY rotate textLength lengthAdjust startOffset"
).split(" "));
const transforms = new Set(["transform", "gradientTransform", "patternTransform"]);

function checkProperty(name: string, value: string, references?: Set<string>) {
  // Only literal values, numeric colors and a single same-document paint/reference.
  // In particular, do not try to decode CSS escapes, comments or variables.
  if (!properties.has(name)) throw Error("Unsupported style property: " + name);
  if (/^[\w\s.,%#+-]+$/.test(value) || /^(?:rgba?|hsla?)\([\d.,% +-]+\)$/i.test(value)) return;
  // Non-ASCII spaces are part of the URL, not CSS whitespace.
  const local = /^url\([ \t\n\r\f]*(["']?)#([\w.:-]+)\1[ \t\n\r\f]*\)$/i.exec(value);
  if (local) {
    references?.add(local[2]);
    return;
  }
  throw Error("Only simple styles and local url(#id) references are supported in " + name + ".");
}

function checkAttribute(name: string, value: string, references?: Set<string>) {
  if (name === "xmlns" && value === namespace) return;
  if (name === "xmlns:xlink" && value === "http://www.w3.org/1999/xlink") return;
  if (name === "href" || name === "xlink:href") {
    if (!/^#[\w.:-]+$/.test(value)) throw Error("Only local #id links are supported.");
    references?.add(value.slice(1));
    return;
  }
  if (name === "aria-labelledby" || name === "aria-describedby") {
    for (const id of value.split(/[ \t\n\r\f]+/)) if (id) references?.add(id);
    return;
  }
  if (name === "style") {
    for (const declaration of value.split(";")) {
      if (!declaration.trim()) continue;
      const colon = declaration.indexOf(":");
      if (colon < 1) throw Error("Invalid inline style.");
      checkProperty(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim(), references);
    }
    return;
  }
  if (properties.has(name)) return checkProperty(name, value.trim(), references);
  if (transforms.has(name)) {
    const rest = value.replace(/(?:matrix|translate|scale|rotate|skewX|skewY)\([\d\s.,eE+-]+\)/g, "");
    if (!/^[\s,]*$/.test(rest)) throw Error("Unsupported SVG transform.");
    return;
  }
  if (!attributes.has(name)) throw Error("Unsupported SVG attribute: " + name);
}

type Element = { name: string; attrs: Map<string, string>; children: (Element | string)[] };

function parse(xml: string, removeMetadata = false): Element {
  const parser = new SaxesParser({ xmlns: true });
  const stack: Element[] = [];
  const references = new Set<string>();
  const removedIds = new Set<string>();
  let root: Element | undefined;
  parser.on("doctype", () => { throw Error("Doctypes and entity declarations are blocked."); });
  parser.on("processinginstruction", () => { throw Error("XML processing instructions are blocked."); });
  parser.on("xmldecl", ({ version, encoding }) => {
    if (version !== "1.0" || (encoding && !/^utf-8$/i.test(encoding))) throw Error("Use UTF-8 XML 1.0.");
  });
  parser.on("opentag", tag => {
    if (stack.length >= 64) throw Error("Too many nested SVG elements.");
    if (!root && tag.name !== "svg") throw Error("Expected an SVG document.");
    if (!elements.has(tag.name)) throw Error("Unsupported SVG element: " + tag.name);
    const removed = removeMetadata && (tag.name === "metadata" || stack.some(node => node.name === "metadata"));
    const attrs = new Map<string, string>();
    for (const { name, value } of Object.values(tag.attributes)) {
      checkAttribute(name, value, removed ? undefined : references);
      if (removed && name === "id") removedIds.add(value);
      attrs.set(name, value);
    }
    const node = { name: tag.name, attrs, children: [] };
    if (!root) {
      attrs.set("xmlns", namespace);
      root = node;
    } else {
      stack.at(-1)!.children.push(node);
    }
    stack.push(node);
  });
  parser.on("closetag", () => { stack.pop(); });
  const text = (value: string) => { stack.at(-1)?.children.push(value); };
  parser.on("text", text);
  parser.on("cdata", text);
  parser.write(xml).close();
  if (!root) throw Error("Expected an SVG document.");
  for (const id of removedIds) {
    if (references.has(id)) throw Error("Cannot remove referenced metadata. Keep metadata to preserve #" + id + ".");
  }
  return root;
}

function escapeXml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;");
}

const coordinates = new Set("x y x1 y1 x2 y2 dx dy r rx ry cx cy fx fy fr width height points d".split(" "));
function round(value: string, precision: number) {
  // Arc flags can run directly into coordinates, so leave arc paths untouched.
  if (/[aA]/.test(value)) return value;
  return value.replace(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi, (token, offset) => {
    const number = Number(token);
    if (!Number.isFinite(number) || Math.abs(number) >= 1e15) return token;
    const rounded = String(Number(Math.abs(number).toFixed(precision)));
    // SVG permits adjacent decimals and implicit separators such as 2.1-.2.
    const sign = /^[+-]/.test(token) ? token[0] : /[\d.]/.test(value[offset - 1] ?? "") ? " " : "";
    return sign + rounded;
  });
}

function serialize(node: Element, options?: Options, preserve = false): string {
  const { name, attrs, children } = node;
  if (options?.removeMetadata && name === "metadata") return "";
  let start = "<" + name;
  for (const [key, value] of attrs) {
    const content = options && coordinates.has(key) ? round(value, options.precision) : value;
    start += ' ' + key + '="' + escapeXml(content).replaceAll('"', "&quot;")
      .replaceAll("\n", "&#10;").replaceAll("\t", "&#9;") + '"';
  }
  const keep = preserve || attrs.get("xml:space") === "preserve" ||
    ["text", "tspan", "textPath", "title", "desc", "metadata"].includes(name);
  const body = children.map(child => {
    if (typeof child !== "string") return serialize(child, options, keep);
    return keep || child.trim() ? escapeXml(child) : "";
  }).join("");
  return body ? start + ">" + body + "</" + name + ">" : start + "/>";
}

function processSvg(xml: string, options?: Options): SvgResult {
  const encoder = new TextEncoder();
  const beforeBytes = encoder.encode(xml).length;
  if (beforeBytes > 1024 * 1024) throw Error("Choose an SVG up to 1 MiB.");
  const svg = serialize(parse(xml, options?.removeMetadata), options);
  parse(svg);
  return { svg, beforeBytes, afterBytes: encoder.encode(svg).length };
}

export async function optimizeSvg(xml: string, options: Options): Promise<SvgResult> {
  if (!options || !Number.isInteger(options.precision) || options.precision < 0 || options.precision > 8 ||
      typeof options.removeMetadata !== "boolean") throw Error("Choose precision 0–8 and a metadata setting.");
  return processSvg(xml, options);
}

export async function processSvgRequest({ xml, options }: SvgRequest): Promise<SvgResponse> {
  try {
    return options ? await optimizeSvg(xml, options) : processSvg(xml);
  } catch (error) {
    return { error: "Invalid or unsupported SVG. " + String(error).slice(0, 240) };
  }
}

if (typeof document === "undefined" && typeof self !== "undefined") {
  self.onmessage = async ({ data }: MessageEvent<SvgRequest>) => self.postMessage(await processSvgRequest(data));
}
