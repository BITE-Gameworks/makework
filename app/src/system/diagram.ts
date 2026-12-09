// Diagrams: pages of shapes, connectors between them, and the rows of classes and tables. Shapes and connectors
// belong to a page, rows to a shape (the policy finds their channel through those).
// A packaged built-in (system/packaged.ts): served like a declared plugin, its logic is the plugin's
// (plugins/builtin/diagram/data.ts). These tables are fixed: new columns go into the plugin's manifest.json.
import type { MockPlugin } from "./backend";
import { declaredPlugin, type DeclaredTable } from "./declared";
import { appVersion } from "../core/version";

const tables: DeclaredTable[] = [
      { name: "diagram_pages", parent: null, channel: true, columns: { channel_id: "bigint", name: "text", z: "decimal", background: "text", grid: "bool", exports: "text" } },
      { name: "diagram_shapes", parent: null, columns: {
        page_id: "bigint", parent_id: "bigint", kind: "text", x: "decimal", y: "decimal", w: "decimal", h: "decimal",
        rotation: "decimal", z: "decimal", text: "text", style: "text", exports: "text", deleted: "bool",
      } },
      { name: "diagram_edges", parent: null, columns: {
        page_id: "bigint", parent_id: "bigint", from_id: "bigint", from_port: "text", from_x: "decimal", from_y: "decimal",
        to_id: "bigint", to_port: "text", to_x: "decimal", to_y: "decimal", points: "text",
        kind: "text", start_arrow: "text", end_arrow: "text", label: "text", start_label: "text", end_label: "text", style: "text",
        deleted: "bool", from_row: "bigint", to_row: "bigint",
      } },
      { name: "diagram_rows", parent: null, columns: {
        shape_id: "bigint", section: "text", z: "decimal", name: "text", type: "text", params: "text", value: "text",
        visibility: "text", marks: "text", deleted: "bool",
      } },
];

export const diagram: MockPlugin = declaredPlugin({
  name: "diagram",
  version: appVersion,
  description: "Collaborative diagrams with shapes and attached connectors.",
  tables,
});
