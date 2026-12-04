import { counted, live } from "../../overviewKit";
import type { OverviewProvider } from "../../types";
import { shapeName, toPage, toShape } from "./model";

export const diagramOverview: OverviewProvider = async (context) => {
  const pages = (await context.rows("diagram_pages")).map(toPage);
  const of = { column: "page_id", ids: pages.map((p) => p.id) };
  const shapes = live(await context.rows("diagram_shapes", of));
  const edges = live(await context.rows("diagram_edges", of));
  const fields = live(await context.rows("diagram_rows", { column: "shape_id", ids: shapes.map((s) => s.id) }));
  const byId = new Map(shapes.map((s) => [s.id, s]));
  const item = (s: (typeof shapes)[number]) => ({ title: shapeName(toShape(s)), icon: "diagram-rect", target: { kind: "shape", id: s.id } });
  return {
    content: [{ title: "Exports", items: shapes.filter((s) => toShape(s).exports.length > 0).map(item) }, { title: "Pages", items: pages.map((p) => ({ title: p.name, icon: "channel-diagram", target: { kind: "page", id: p.id } })) }],
    stats: [counted(shapes.length, "shape"), counted(edges.length, "connector"), counted(pages.length, "page")],
    // The tables don't keep who drew what.
    members: [],
    contribution: "shape",
    texts: [
      ...shapes.map((s) => ({ text: `${s.text ?? ""}\n${s.style ?? ""}`, in: () => item(s) })),
      ...edges.map((e) => ({ text: `${e.label ?? ""}\n${e.style ?? ""}`, in: () => ({ title: String(e.label || "Connector"), icon: "forward", target: { kind: "page", id: Number(e.page_id) } }) })),
      ...fields.map((f) => ({ text: String(f.value ?? ""), in: () => item(byId.get(Number(f.shape_id))!) })),
    ],
  };
};
