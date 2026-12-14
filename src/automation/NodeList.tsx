import { useState } from "react";
import { actions, applyPreset, label, type NodeSpec } from "./actions";
import { routes, type Edge, type Graph, type Route } from "./graph";
import { Presets } from "./Presets";
import { StepSettings } from "./Steps";

export function Outline({ graph, copy }: { graph: Graph; copy(ids: string[]): void }) {
  const [choice, setChoice] = useState<{ graph: Graph; route: Route }>();
  let paths: Route[];
  try { paths = routes(graph); }
  catch { return <p>Read-only until all connections are complete. Return to Advanced to finish the graph.</p>; }
  const route = choice?.graph === graph ? choice.route : undefined;
  const excluded = graph.nodes.filter(n => n.kind === "condition" || !route?.nodes.includes(n));
  return <section className="tool-section" style={{ overflowWrap: "anywhere" }}>
    <h2>Paths</h2>
    <p className="tool-note">Steps is read-only for branches and conditions. Edit these paths in Advanced.</p>
    {paths.map(path => <div key={path.nodes.at(-1)!.id}>
      <p>{path.nodes.map((n, i) => label(n) + (n.kind === "condition" ? " (" + path.edges[i].port + ")" :
        n.kind === "export" ? " · " + n.settings.folder : "")).join(" → ")}</p>
      <button className="wwk-btn sm" onClick={() => setChoice({ graph, route: path })}>Copy path as new workflow</button>
    </div>)}
    {route && <div role="group" aria-label="Confirm path copy">
      <p>This copy runs unconditionally. The saved original stays intact.</p>
      <p>Excluded · {excluded.map(n => label(n) + (n.kind === "export" ? " · " + n.settings.folder : "")).join(", ")}</p>
      <div className="tool-row">
        <button className="wwk-btn primary" onClick={() => copy(route.nodes.map(n => n.id))}>Create copy</button>
        <button className="wwk-btn" onClick={() => setChoice(undefined)}>Cancel</button>
      </div>
    </div>}
  </section>;
}

export type EditorProps = { graph: Graph; change(graph: Graph): void; task(operation: () => Promise<void>): void };
type Props = EditorProps & { node: NodeSpec; select(id: string): void; targets: NodeSpec[];
  connect(id: string, port: Edge["port"]): void };

export function NodeList({ graph, node, select, targets, connect, change, task }: Props) {
  const { nodes, edges } = graph;
  const [to, setTo] = useState("");
  const [port, setPort] = useState<"true" | "false">("true");
  const destination = targets.some(n => n.id === to) ? to : "";
  const name = (id: string) => {
    const i = nodes.findIndex(n => n.id === id);
    return i + 1 + " · " + label(nodes[i]);
  };
  const update = (next: NodeSpec) => change({ ...graph, nodes: nodes.map(n => n.id === node.id ? next : n) });
  const { hint, tool } = actions[node.kind];
  return <section className="tool-section" style={{ overflowWrap: "anywhere" }}>
    <div className="tool-row">
      <h2>Node list</h2>
      <select aria-label="Select node" className="wwk-input" value={node.id} style={{ minWidth: 0, flex: "1 1 160px" }}
        onChange={e => select(e.target.value)}>
        {nodes.map(n => <option key={n.id} value={n.id}>{name(n.id)}</option>)}
      </select>
      {tool && <Presets key={node.id} step tool={tool} draft={node.settings} apply={settings => update(applyPreset(node, settings))} />}
      {node.kind !== "input" && <button className="wwk-btn sm" onClick={() => {
        const positions = { ...graph.positions };
        delete positions[node.id];
        change({ ...graph, positions, nodes: nodes.filter(n => n !== node),
          edges: edges.filter(e => e.from !== node.id && e.to !== node.id) });
      }}>Remove node</button>}
    </div>
    <p className="tool-note">{hint}</p>
    <StepSettings key={node.id} node={node} change={update} task={task} />
    {edges.filter(e => e.from === node.id || e.to === node.id).map(e =>
      <div className="tool-row" key={e.to}>
        <span>{name(e.from)} ({e.port}) → {name(e.to)}</span>
        <button className="wwk-btn sm" onClick={() => change({ ...graph, edges: edges.filter(item => item !== e) })}>Disconnect</button>
      </div>)}
    {node.kind !== "export" && node.kind !== "skip" && <div className="tool-row">
      {node.kind === "condition" && <select className="wwk-input" aria-label="Output port" value={port}
        onChange={e => setPort(e.target.value as typeof port)}>
        <option value="true">True</option><option value="false">False</option>
      </select>}
      <select aria-label="Connect to" className="wwk-input" style={{ minWidth: 0, flex: "1 1 160px" }} value={destination}
        onChange={e => setTo(e.target.value)}>
        <option value="">{targets.length ? "Connect to…" : "Add a node or disconnect an input"}</option>
        {targets.map(n => <option key={n.id} value={n.id}>{name(n.id)}</option>)}
      </select>
      <button className="wwk-btn" disabled={!destination}
        onClick={() => connect(destination, node.kind === "condition" ? port : "out")}>Connect</button>
    </div>}
  </section>;
}
