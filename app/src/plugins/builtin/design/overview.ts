import { counted, live, tally } from "../../overviewKit";
import type { OverviewProvider } from "../../types";
import { nodeIcon, toNode } from "./model";

export const designOverview: OverviewProvider = async (context) => {
  const rows = live(await context.rows("design_nodes"));
  const nodes = rows.map(toNode);
  const item = (n: (typeof nodes)[number]) => ({ title: n.name.trim() || "Untitled", icon: nodeIcon(n), target: { kind: "node", id: n.id } });
  const components = nodes.filter((n) => n.props.main || n.props.variantSet);
  const frames = nodes.filter((n) => n.kind === "frame" && n.parentId === null && !components.includes(n));
  return {
    content: [{ title: "Exports", items: nodes.filter((n) => n.props.exports.length > 0).map(item) }, { title: "Frames", items: frames.map(item) }, { title: "Components", items: components.map(item) }],
    stats: [
      counted(nodes.length, "layer"), counted(frames.length, "frame"), counted(components.length, "component"),
      counted(nodes.filter((n) => n.kind === "image").length, "image"),
    ],
    members: tally(rows.map((r) => r.author_id)),
    contribution: "layer",
    texts: rows.map((r, i) => ({ text: String(r.props ?? ""), in: () => item(nodes[i]) })),
  };
};
