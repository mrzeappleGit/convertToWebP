import { actions, checkSettings, createNode, type Media, type NodeSpec } from "./actions";
import { listRecords, saveRecord } from "./library";

export type { NodeSpec };
export type Edge = { from: string; to: string; port: "out" | "true" | "false" };
export type Graph = {
  version: 1; id: string; nodes: NodeSpec[]; edges: Edge[]; positions: Record<string, [number, number]>;
};
export type Issue = { node?: string; message: string };
export type Workflow = { name: string; graph: Graph };

export function linear(nodes: NodeSpec[], previous?: Graph): Graph {
  const edges = nodes.slice(1).map(({ id }, i): Edge => ({ from: nodes[i].id, to: id, port: "out" }));
  return { version: 1, id: previous?.id ?? crypto.randomUUID(), nodes, edges,
    positions: Object.fromEntries(nodes.flatMap(({ id }) => previous?.positions[id] ? [[id, previous.positions[id]]] : [])) };
}
export function blank(): Graph {
  return linear([createNode("input"), createNode("export")]);
}

const record = (v: unknown): v is object => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: unknown, keys: string[]) => record(v) && Object.keys(v).length === keys.length &&
  keys.every(key => Object.hasOwn(v, key));
const validId = (id: string) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(id) && !Object.hasOwn(Object.prototype, id);

// Refuse unknown versions and fields rather than overwriting a newer local document.
function schema(graph: Graph) {
  if (!exact(graph, ["version", "id", "nodes", "positions", "edges"]) || graph.version !== 1 ||
      !validId(graph.id) || !Array.isArray(graph.nodes) || graph.nodes.length > 100 ||
      !Array.isArray(graph.edges) || graph.edges.length > 100 || !record(graph.positions)) return false;
  const ids = new Set<string>();
  for (const node of graph.nodes) {
    if (!exact(node, ["id", "kind", "settings"]) || !validId(node.id) || ids.has(node.id) ||
        typeof node.kind !== "string" || !Object.hasOwn(actions, node.kind)) return false;
    const defaults = actions[node.kind].defaults;
    const settings: Record<string, unknown> = node.settings;
    if (!exact(settings, Object.keys(defaults)) ||
        Object.entries(defaults).some(([key, value]) => typeof settings[key] !== typeof value)) return false;
    ids.add(node.id);
  }
  return graph.edges.every(edge => exact(edge, ["from", "to", "port"]) && ids.has(edge.from) && ids.has(edge.to) &&
    ["true", "false", "out"].includes(edge.port)) && Object.entries(graph.positions).every(([id, xy]) => ids.has(id)
      && Array.isArray(xy) && xy.length === 2 && xy.every(Number.isFinite));
}

export type FileFacts = { type?: string; bytes?: number; width?: number; height?: number; duration?: number };
export type Route = { nodes: NodeSpec[]; edges: Edge[] };

// Connections are attached only to the in-memory view. The persisted graph
// keeps one authoritative edge list for both editors.
export function selectEdges(node: NodeSpec & { edges?: Edge[] }, facts: FileFacts): Edge[] {
  const outgoing = (node.edges ?? []).filter(e => e.from === node.id);
  if (node.kind !== "condition") return outgoing.filter(e => e.port === "out");
  checkSettings(node);
  const { fact, operator, value } = node.settings;
  const current = facts[fact];
  if (current == null || (fact === "type" ? !current : !Number.isFinite(current)))
    throw Error("The current result's " + fact + " is unavailable.");
  const equal = typeof current === "string"
    ? value.toLowerCase().split(",").some(ext => ext.trim() === current.toLowerCase()) : current === +value;
  const matched = operator === "=" ? equal : operator === "!=" ? !equal : operator === ">" ? +current > +value
    : operator === "<" ? +current < +value : operator === ">=" ? +current >= +value : +current <= +value;
  return outgoing.filter(e => e.port === String(matched));
}

export function routes(graph: Graph): Route[] {
  if (!schema(graph)) throw Error("Incompatible workflow version, action, settings or connection.");
  const inputs = graph.nodes.filter(n => n.kind === "input");
  if (inputs.length !== 1) throw Error("Use exactly one input.");
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  const seen = new Set<string>();
  const result: Route[] = [];
  function visit(node: NodeSpec, prior: NodeSpec[], edges: Edge[]) {
    if (seen.has(node.id)) throw Error("Cannot merge inputs or form a cycle.");
    seen.add(node.id);
    const path = [...prior, node];
    const outgoing = graph.edges.filter(e => e.from === node.id);
    if (node.kind === "export" || node.kind === "skip") {
      if (outgoing.length) throw Error("Export and Skip cannot have outgoing connections.");
      result.push({ nodes: path, edges });
      return;
    }
    if (node.kind === "condition") {
      if (!outgoing.some(e => e.port === "true") || !outgoing.some(e => e.port === "false") || outgoing.some(e => e.port === "out"))
        throw Error("Connect both true and false outputs of each condition.");
    } else if (!outgoing.length || outgoing.some(e => e.port !== "out")) {
      throw Error("Connect each output to a path ending at Export or Skip.");
    }
    for (const edge of outgoing) visit(nodes.get(edge.to)!, path, [...edges, edge]);
  }
  visit(inputs[0], [], []);
  if (seen.size !== nodes.size) throw Error("Connect all nodes and remove cycles.");
  return result;
}

export function ordered(graph: Graph): NodeSpec[] {
  const paths = routes(graph);
  if (paths.length !== 1) throw Error("Steps needs a single unconditional path.");
  return paths[0].nodes;
}

export function isLinear(graph: Graph) {
  try { ordered(graph); return true; }
  catch { return false; }
}

export function copyPath(graph: Graph, ids: string[]): Graph {
  const route = routes(graph).find(r => ids.length === r.nodes.length && r.nodes.every((n, i) => n.id === ids[i]));
  if (!route) throw Error("Choose a complete route.");
  const nodes = route.nodes.filter(n => n.kind !== "condition");
  return structuredClone({ ...linear(nodes, graph), id: crypto.randomUUID() });
}

export function validate(graph: Graph): Issue[] {
  const issues: Issue[] = [];
  try {
    for (const { nodes } of routes(graph)) {
      let type: Media | undefined;
      let format: string | undefined;
      for (const node of nodes) {
        const action = actions[node.kind];
        try {
          checkSettings(node);
          if (type && action.input && (action.input === "media" ? !["video", "audio"].includes(type) : type !== action.input))
            throw Error("Incompatible input type.");
          if (node.kind === "condition" && type) {
            const { fact } = node.settings;
            if ((fact === "duration" && !["video", "audio"].includes(type)) ||
                (["width", "height"].includes(fact) && (!["video", "image"].includes(type) || format === "AVIF" || format === "ICO")))
              throw Error(fact + " is unavailable on " + type + " results.");
          }
          if (action.input === "image" && (format === "AVIF" || format === "ICO"))
            throw Error("Move AVIF or ICO conversion after image edits.");
          if (node.kind === "metadata" && format && !["PNG", "JPEG", "JPEGLI", "WebP"].includes(format))
            throw Error("Metadata cleanup needs JPEG, PNG or WebP.");
        } catch (e) {
          if (!issues.some(i => i.node === node.id))
            issues.push({ node: node.id, message: action.title + " · " + (e instanceof Error ? e.message : String(e)) });
        }
        type = action.output ?? type;
        if (node.kind === "convert") format = node.settings.format;
        else if (node.kind === "background") format = node.settings.format === "png" ? "PNG" : "WebP";
        else if (action.output === "image" && node.kind !== "metadata") format = "PNG";
      }
    }
  } catch (e) { issues.push({ message: String(e) }); }
  return issues;
}

export async function listWorkflows(): Promise<Workflow[]> {
  return (await listRecords("workflows")).flatMap(({ value, id }) => {
    const graph = value.graph as Graph;
    if (!exact(value, ["name", "graph"]) || graph?.id !== id) return [];
    try { routes(graph); }
    catch { return []; }
    return [{ name: String(value.name), graph: structuredClone(graph) }];
  });
}

export async function saveWorkflow(name: string, graph: Graph) {
  routes(graph);
  await saveRecord("workflows", graph.id, 1, { name: name.trim(), graph: structuredClone(graph) });
}
