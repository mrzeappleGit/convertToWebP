import { parse } from "acorn";
import { minify as printJs } from "terser";
import { parser as html } from "@lezer/html";
import { parser as css } from "@lezer/css";
import type { SyntaxNode } from "@lezer/common";
import { formatDialect, sqlite } from "sql-formatter";
import parseSql from "sqlite-parser";

export type Language = "html" | "css" | "js" | "sql";
export type Indent = "2" | "4" | "tab";
export type FormatRequest = { text: string; lang: Language; indent: Indent; minify: boolean };
export type FormatResult = { output: string } | { error: string };

async function javascript(text: string, indent: Indent, minify: boolean) {
  // Terser accepts some invalid programs (e.g. duplicate lexical bindings).
  // Validate scripts and ES modules without evaluating the draft.
  let sourceType: "script" | "module" = "script";
  try {
    parse(text, { ecmaVersion: "latest", sourceType });
  } catch {
    sourceType = "module";
    parse(text, { ecmaVersion: "latest", sourceType });
  }
  const { code } = await printJs(text, {
    compress: false, mangle: false, module: sourceType === "module",
    format: {
      beautify: !minify, indent_level: indent === "tab" ? 1 : Number(indent),
      comments: true, preserve_annotations: true, inline_script: false,
      keep_numbers: true, keep_quoted_props: true, quote_style: 3,
    },
  });
  if (code === undefined) throw Error("JavaScript produced no output.");
  if (indent !== "tab" || minify) return code;
  // Only replace indentation before tokens, never inside tagged templates.
  const lines = code.split("\n");
  let afterTemplateText = false;
  function tab(line: number, column: number) {
    if (column && /^ +$/.test(lines[line - 1].slice(0, column))) {
      lines[line - 1] = "\t".repeat(column) + lines[line - 1].slice(column);
    }
  }
  parse(code, {
    sourceType, ecmaVersion: "latest", locations: true,
    onToken(token) {
      if (!afterTemplateText && token.type.label !== "template") tab(token.loc!.start.line, token.loc!.start.column);
      afterTemplateText = token.type.label === "template";
    },
    onComment(_block, _value, _start, _end, loc) { tab(loc!.line, loc!.column); },
  });
  return lines.join("\n");
}

function sql(text: string, indent: Indent, minify: boolean) {
  const original = parseSql(text);
  // SQLite doubles quotes inside strings and identifiers. Preserve these,
  // bracketed names, block comments and the newline ending each -- comment.
  const protectedToken = /('(?:''|[^'])*'|"(?:""|[^"])*"|\x60(?:\x60\x60|[^\x60])*\x60|\[[^\]]*\]|\/\*[\s\S]*?\*\/|--[^\n]*(?:\n|$))/g;
  const result = minify
    ? text.split(protectedToken)
        .map((part, index) => index % 2 ? part : part.replace(/[ \r\n\t\f]+/g, " ")).join("")
    : formatDialect(text, { dialect: sqlite, useTabs: indent === "tab", tabWidth: indent === "4" ? 4 : 2 });
  if (JSON.stringify(original) !== JSON.stringify(parseSql(result)) ||
    JSON.stringify(text.match(protectedToken)) !== JSON.stringify(result.match(protectedToken))) {
    throw Error("Cannot safely reformat this SQLite statement.");
  }
  return result;
}

const blocks = /^(?:html|body|head|main|section|div|article|aside|header|footer|nav|ul|ol|li|table|thead|tbody|tfoot|tr|td|th|p|h[1-6]|form|fieldset|blockquote|figure)$/;
const optionalEnd = /^(?:html|body|head|p|li|dt|dd|rt|rp|option|optgroup|colgroup|thead|tbody|tfoot|tr|td|th)$/;

function markup(text: string, lang: "html" | "css", unit: string, minify: boolean) {
  const tree = (lang === "html" ? html : css).parse(text);
  const raw = (node: SyntaxNode) => text.slice(node.from, node.to);
  function tag(element: SyntaxNode) {
    const name = element.firstChild?.getChild("TagName");
    return name ? raw(name).toLowerCase() : "";
  }
  let hasStylesheet = false;
  function plainBlock(element: SyntaxNode) {
    return element.name === "Element" && blocks.test(tag(element)) &&
      !element.firstChild!.getChildren("Attribute").some(attr => /^(?:style|class|id)$/i.test(raw(attr.firstChild!)));
  }
  tree.iterate({
    enter(node) {
      if (node.type.isError || node.name === "MismatchedCloseTag") throw Error("Check syntax at offset " + node.from);
      if (node.name === "TagName" && /^(?:style|link)$/i.test(raw(node.node))) hasStylesheet = true;
      if (node.name === "Element" && node.node.firstChild?.name === "OpenTag" &&
        node.node.lastChild?.name !== "CloseTag" && !optionalEnd.test(tag(node.node))) {
        throw Error("Missing closing tag for " + tag(node.node));
      }
    },
  });

  const space = minify ? "" : " ";
  const line = (depth: number) => minify ? "" : "\n" + unit.repeat(depth);
  function print(node: SyntaxNode, depth: number): string {
    if (depth > 128) throw Error("Nesting is too deep.");
    if (!node.firstChild) return raw(node);
    const children: SyntaxNode[] = [];
    for (let child: SyntaxNode | null = node.firstChild; child; child = child.nextSibling) children.push(child);
    if (lang === "html") {
      if (node.name === "Document") return children.map(child => print(child, depth)).join("");
      if (node.name === "Attribute") return children.map(raw).join("");
      if (node.name === "OpenTag" || node.name === "SelfClosingTag") {
        return children.map(child => {
          if (child.name === "Attribute") return " " + print(child, depth);
          return raw(child) === "/>" ? " />" : raw(child);
        }).join("");
      }
      if (node.name !== "Element") return raw(node);
      const opening = print(node.firstChild, depth);
      if (!blocks.test(tag(node)) || node.lastChild?.name !== "CloseTag") {
        return opening + text.slice(node.firstChild.to, node.to);
      }
      if (/\bwhite-space\s*:/i.test(raw(node.firstChild))) return raw(node);
      // CSS can turn a block into inline content. Only change text boundaries
      // between unstyled blocks when no stylesheet can override their display.
      const body = children.slice(1, -1).filter(child => child.name !== "Text" || /[^\t\n\r ]/.test(raw(child)));
      const layout = !hasStylesheet && plainBlock(node) && body.length && body.every(plainBlock);
      if (!layout) return children.map(child => print(child, depth + 1)).join("");
      return opening + body.map(child => line(depth + 1) + print(child, depth + 1)).join("")
        + line(depth) + raw(node.lastChild!);
    }

    if (node.name === "Declaration") {
      if (node.firstChild.name === "VariableName") {
        return text.slice(node.from, node.nextSibling?.from ?? node.to);
      }
      const colon = node.getChild(":");
      if (!colon || !colon.nextSibling) throw Error("Missing CSS property value.");
      return text.slice(node.from, colon.to) + space + text.slice(colon.to, node.to).replace(/^[ \t\r\n\f]+/, "");
    }
    if (node.name === "Block" || node.name === "StyleSheet") {
      let result = "";
      for (const child of children) {
        const inner = node.name === "Block" && child.name !== "{" && child.name !== "}";
        const level = inner ? depth + 1 : depth;
        const followsVariable = child.prevSibling?.firstChild?.name === "VariableName";
        if (result && child.name !== ";" && !followsVariable) result += line(level);
        result += print(child, level);
      }
      return result;
    }
    const block = node.getChild("Block");
    if (!block) return raw(node);
    // The selector's last token may end in escaped whitespace. Discard only
    // the gap between that token and the opening brace.
    return text.slice(node.from, block.prevSibling?.to ?? block.from) + space + print(block, depth);
  }
  return print(tree.topNode, 0);
}

export async function formatCode(text: string, lang: Language, indent: Indent, minify: boolean): Promise<string> {
  if (new TextEncoder().encode(text).length > 1024 * 1024) throw Error("Use a draft up to 1 MiB.");
  if (!text.trim()) throw Error("Enter code first.");
  switch (lang) {
    case "js": return javascript(text, indent, minify);
    case "sql": return sql(text, indent, minify);
    case "html":
    case "css": return markup(text, lang, indent === "tab" ? "\t" : " ".repeat(Number(indent)), minify);
    default: throw Error("Unsupported language.");
  }
}

if (typeof document === "undefined" && typeof self !== "undefined") {
  self.onmessage = async ({ data }: MessageEvent<FormatRequest>) => {
    const { text, lang, indent, minify } = data;
    try {
      self.postMessage({ output: await formatCode(text, lang, indent, minify) });
    } catch (error) {
      self.postMessage({ error: "Invalid or unsupported syntax. " + String(error).slice(0, 240) });
    }
  };
}
