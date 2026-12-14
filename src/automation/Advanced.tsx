import { useState, type PointerEvent } from "react";
import { actions, createNode, label, type Kind } from "./actions";
import type { Edge, Graph } from "./graph";
import { NodeList, type EditorProps } from "./NodeList";
import { ModelStatus } from "./Steps";

type Point = [number, number];
type Drag = { id?: string; start: Point; origin: Point; current: Point };
const width = 176;
const home: Point = [0, 0];

// Use one row per leaf and center parents over their children.
function layout({ nodes, edges }: Graph) {
  const positions: Graph["positions"] = {};
  let row = 0;
  function place(id: string, depth: number): number {
    const children = edges.filter(e => e.from === id).map(e => place(e.to, depth + 1));
    const y = children.length ? (children[0] + children.at(-1)!) / 2 : 20 + row++ * 108;
    positions[id] = [20 + depth * 226, y];
    return y;
  }
  for (const node of nodes) if (!edges.some(e => e.to === node.id)) place(node.id, 0);
  return positions;
}

export function Advanced({ graph, change, task }: EditorProps) {
  const [selected, setSelected] = useState("");
  const [kind, setKind] = useState<Kind>("condition");
  const [armed, setPort] = useState<Edge["port"]>();
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>(home);
  const [drag, setDrag] = useState<Drag>();
  const { nodes, edges } = graph;
  const node = nodes.find(n => n.id === selected) ?? nodes[0];
  const port = selected === node.id ? armed : undefined;
  const positions = { ...layout(graph), ...graph.positions };
  if (drag?.id) positions[drag.id] = drag.current;
  const [x, y] = drag && !drag.id ? drag.current : pan;
  const ancestors = new Set([node.id]);
  let incoming = edges.find(e => e.to === node.id);
  while (incoming && !ancestors.has(incoming.from)) {
    ancestors.add(incoming.from);
    const parent = incoming.from;
    incoming = edges.find(e => e.to === parent);
  }
  const targets = nodes.filter(n => n.kind !== "input" && !ancestors.has(n.id) && !edges.some(e => e.to === n.id));
  function select(id: string) {
    setPort(undefined);
    setSelected(id);
  }
  function focus([left, top]: Point) {
    setPan([40 - left * zoom, 70 - top * zoom]);
  }
  function connect(to: string, output: Edge["port"]) {
    if (!targets.some(n => n.id === to)) return;
    change({ ...graph, positions, edges: [...edges, { from: node.id, to, port: output }] });
    setPort(undefined);
  }
  function add() {
    const next = createNode(kind);
    const point: Point = [positions[node.id][0] + 226, positions[node.id][1]];
    while (Object.values(positions).some(([a, b]) => Math.abs(a - point[0]) < 190 && Math.abs(b - point[1]) < 100)) point[1] += 108;
    change({ ...graph, nodes: [...nodes, next], positions: { ...positions, [next.id]: point } });
    select(next.id);
    focus(point);
  }
  function start(e: PointerEvent, id?: string) {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (id) select(id);
    const origin = id ? positions[id] : pan;
    setDrag({ id, origin, current: origin, start: [e.clientX, e.clientY] });
  }
  function move(e: PointerEvent) {
    if (!drag) return;
    const scale = drag.id ? zoom : 1;
    setDrag({ ...drag, current: [drag.origin[0] + (e.clientX - drag.start[0]) / scale,
      drag.origin[1] + (e.clientY - drag.start[1]) / scale] });
  }
  function end() {
    if (drag?.id && drag.current.some((v, i) => v !== drag.origin[i])) change({ ...graph, positions });
    else if (drag && !drag.id) setPan(drag.current);
    setDrag(undefined);
  }
  return <>
    <section className="tool-section">
      <div className="tool-row">
        <select className="wwk-input" aria-label="Action" value={kind} onChange={e => setKind(e.target.value as Kind)}>
          {Object.entries(actions).filter(([key]) => key !== "input")
            .map(([key, action]) => <option key={key} value={key}>{action.title}</option>)}
        </select>
        <button className="wwk-btn" disabled={nodes.length >= 100} onClick={add}>Add node</button>
        <button className="wwk-btn sm" onClick={() => { setPan(home); setZoom(1); change({ ...graph, positions: layout(graph) }); }}>Auto layout</button>
        <button className="wwk-btn sm" aria-label="Zoom out" disabled={zoom <= .25} onClick={() => setZoom(zoom - .25)}>−</button>
        <span>{zoom * 100}%</span>
        <button className="wwk-btn sm" aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom(zoom + .25)}>+</button>
      </div>
      <p className="tool-note">{actions[kind].hint}</p>
      {(kind === "background" || kind === "captions") && <ModelStatus key={kind} kind={kind} />}
      <p className="tool-note">Move a node by its title or with Shift + arrow keys. Drag the background or use arrow keys to pan.
        Choose an output, then an input, or connect in the node list.</p>
      <div aria-label="Workflow canvas" role="group" tabIndex={0}
        style={{ position: "relative", height: 246, overflow: "hidden", touchAction: "none", cursor: "grab",
          border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface)" }}
        onPointerDown={e => start(e)} onPointerMove={move} onPointerUp={end} onPointerCancel={() => setDrag(undefined)}
        onKeyDown={e => {
          if (e.currentTarget.closest("fieldset:disabled")) return;
          const delta: Record<string, Point> = { ArrowLeft: [48, 0], ArrowRight: [-48, 0], ArrowUp: [0, 48], ArrowDown: [0, -48] };
          if (e.key === "Escape") setPort(undefined);
          if (!Object.hasOwn(delta, e.key)) return;
          e.preventDefault();
          const [dx, dy] = delta[e.key];
          if (e.shiftKey) {
            const [left, top] = positions[node.id];
            change({ ...graph, positions: { ...positions, [node.id]: [left - dx / 4, top - dy / 4] } });
          } else setPan([x + dx, y + dy]);
        }}>
        <div aria-hidden style={{ position: "absolute", inset: 0, transformOrigin: "0 0",
          transform: "translate(" + x + "px," + y + "px) scale(" + zoom + ")" }}>
          <svg style={{ position: "absolute", overflow: "visible", pointerEvents: "none" }}>
            {edges.map(edge => {
              const [a, b] = positions[edge.from], [c, d] = positions[edge.to];
              const start = a + width, top = b + (edge.port === "true" ? 45 : edge.port === "false" ? 71 : 58);
              return <path key={edge.to} d={`M${start} ${top} C${start + 40} ${top} ${c - 40} ${d + 58} ${c} ${d + 58}`}
                fill="none" stroke={edge.port === "false" ? "var(--secondary)" : "var(--primary)"} strokeWidth={2} />;
            })}
          </svg>
          {nodes.map((n, i) => {
            const [left, top] = positions[n.id];
            const outputs: Edge["port"][] = n.kind === "condition" ? ["true", "false"] :
              n.kind === "skip" || n.kind === "export" ? [] : ["out"];
            return <div key={n.id} onPointerDown={e => e.stopPropagation()} style={{ position: "absolute", top, left, width, height: 86,
              background: "var(--surface-2)", borderRadius: 9, border: "1px solid var(--border-strong)",
              outline: n === node ? "2px solid var(--primary)" : undefined }}>
              <button tabIndex={-1} className="wwk-btn sm" title={label(n)} onPointerDown={e => start(e, n.id)}
                style={{ width: "100%", display: "block", height: 30, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "move" }}>
                {i + 1} · {label(n)}
              </button>
              <div style={{ display: "flex", alignItems: "center", height: 54 }}>
                {n.kind !== "input" && <button tabIndex={-1} className="wwk-btn sm" disabled={!port || !targets.includes(n)}
                  onClick={() => port && connect(n.id, port)}>In</button>}
                <div style={{ marginLeft: "auto", display: "grid" }}>
                  {outputs.map(output => <button tabIndex={-1} key={output} style={{ height: 26 }} className="wwk-btn sm"
                    onClick={() => { setSelected(n.id); setPort(n === node && port === output ? undefined : output); }}>
                    {output} {n === node && port === output ? "●" : "→"}
                  </button>)}
                </div>
              </div>
            </div>;
          })}
        </div>
      </div>
      {port && <p role="status">Choose a free input for {label(node)} ({port}).</p>}
    </section>
    <NodeList {...{ graph, change, task, node, targets, connect }} select={id => { select(id); focus(positions[id]); }} />
  </>;
}
