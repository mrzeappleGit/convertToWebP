import { actions, checkSettings, createNode, type NodeSpec } from "./actions";
import { listRecords, saveRecord } from "./library";

export type { NodeSpec };
export type Edge = { from: string; to: string; port: "out" };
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
    edge.port === "out") && Object.entries(graph.positions).every(([id, xy]) => ids.has(id)
      && Array.isArray(xy) && xy.length === 2 && xy.every(Number.isFinite));
}

// Traverse edges, not serialized node order. A document with extra paths must
// never be presented as an editable linear workflow.
export function ordered(graph: Graph): NodeSpec[] {
  if (!schema(graph)) throw Error("Incompatible workflow version, action, settings or connection.");
  const inputs = graph.nodes.filter(n => n.kind === "input");
  if (inputs.length !== 1) throw Error("Use exactly one input.");
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const next = new Map<string, NodeSpec>();
  const inbound = new Set<string>();
  for (const { from, to } of graph.edges) {
    if (inbound.has(to) || to === inputs[0].id) throw Error("Cannot merge inputs or connect back to Input.");
    if (next.has(from)) throw Error("Steps needs a single path.");
    next.set(from, nodes.get(to)!);
    inbound.add(to);
  }
  const path: NodeSpec[] = [];
  let node: NodeSpec | undefined = inputs[0];
  while (node) {
    path.push(node);
    const terminal = node.kind === "export" || node.kind === "skip";
    node = next.get(node.id);
    if (terminal !== !node) throw Error("Every path must end at Export or Skip.");
  }
  if (path.length !== nodes.size) throw Error("Remove disconnected steps and cycles.");
  return path;
}

export function validate(graph: Graph): Issue[] {
  const issues: Issue[] = [];
  let type: "image" | "svg" | undefined;
  let format: string | undefined;
  try {
    for (const node of ordered(graph)) {
      const action = actions[node.kind];
      try {
        checkSettings(node);
        if (type && action.input && type !== action.input) throw Error("Incompatible input type.");
        if (action.input === "image" && (format === "AVIF" || format === "ICO"))
          throw Error("Move AVIF or ICO conversion after image edits.");
        if (node.kind === "metadata" && format && !["PNG", "JPEG", "JPEGLI", "WebP"].includes(format))
          throw Error("Metadata cleanup needs JPEG, PNG or WebP.");
      } catch (e) {
        issues.push({ node: node.id, message: action.title + " · " + (e instanceof Error ? e.message : String(e)) });
      }
      type = action.output ?? type;
      if (node.kind === "convert") format = node.settings.format;
      else if (node.kind === "background") format = node.settings.format === "png" ? "PNG" : "WebP";
      else if (action.output === "image" && node.kind !== "metadata") format = "PNG";
    }
  } catch (e) { issues.push({ message: String(e) }); }
  return issues;
}

export async function listWorkflows(): Promise<Workflow[]> {
  return (await listRecords("workflows")).flatMap(({ value, id }) => {
    const graph = value.graph as Graph;
    if (!exact(value, ["name", "graph"]) || graph?.id !== id) return [];
    try { ordered(graph); }
    catch { return []; }
    return [{ name: String(value.name), graph: structuredClone(graph) }];
  });
}

export async function saveWorkflow(name: string, graph: Graph) {
  ordered(graph);
  await saveRecord("workflows", graph.id, 1, { name: name.trim(), graph: structuredClone(graph) });
}
