import { createNode, type NodeSpec } from "./actions";
import { linear, routes, type Graph } from "./graph";

export const templateNames: Readonly<Record<string, string>> = {
  website: "Website Image Optimizer",
  youtube: "YouTube Publishing Kit",
  social: "Social Media Export Pack",
  podcast: "Podcast Audio Preparation",
  branding: "Client Branding Pack",
  privacy: "Privacy and Metadata Cleanup",
};

const destination = (name: string) => createNode("export", { name });
const logo = () => createNode("watermark", { useLogo: true });
const social = (name: string, height: number) => [
  createNode("crop", { width: 1080, height }),
  createNode("rename", { suffix: "-" + name.toLowerCase() }),
  destination(name),
];

function template(id: string, prefix: NodeSpec[], ...branches: NodeSpec[][]): Graph {
  const graph = linear([createNode("input"), ...prefix]);
  graph.id = id;
  const fork = graph.nodes.at(-1)!;
  branches.forEach((nodes, index) => {
    const { edges } = linear([fork, ...nodes]);
    if (fork.kind === "condition") edges[0].port = index === 0 ? "true" : "false";
    graph.nodes.push(...nodes);
    graph.edges.push(...edges);
  });
  // Check graph structure now. Missing folders, time and kit are intentional
  // and go through the same settings validation as a hand-built workflow.
  routes(graph);
  for (const node of graph.nodes) {
    Object.freeze(node.settings);
    Object.freeze(node);
  }
  graph.edges.forEach(Object.freeze);
  Object.freeze(graph.edges);
  Object.freeze(graph.nodes);
  Object.freeze(graph.positions);
  return Object.freeze(graph);
}

const catalog = Object.freeze([
  template("website", [createNode("fit"), createNode("metadata"), createNode("rename", { slug: true }),
    createNode("convert", { sizeMode: "target" }), destination("Website")]),
  template("youtube", [],
    [createNode("video"), destination("MP4")],
    [createNode("frame"), destination("Thumbnail")],
    [createNode("captions"), destination("SRT")]),
  template("social", [], social("Square", 1080), social("Portrait", 1350), social("Vertical", 1920)),
  template("podcast", [],
    [createNode("audio", { format: "wav" }), destination("WAV master")],
    [createNode("audio"), destination("MP3 distribution")]),
  template("branding", [],
    [createNode("fit"), logo(), createNode("convert"), destination("Web")],
    [createNode("crop"), logo(), destination("Social")]),
  template("privacy", [createNode("condition")],
    [createNode("metadata"), destination("Clean photos")], [createNode("skip")]),
]);

export function templates(): readonly Graph[] {
  return catalog;
}

export function instantiate(template: Graph): Graph {
  routes(template);
  return { ...structuredClone(template), id: crypto.randomUUID() };
}
