// Design documents. Every layer is a row; frames hold other layers through parent_id.
// Positions are the unrotated box's top left in the parent's coordinates, rotation turns it around its center.
// A packaged built-in (system/packaged.ts): served like a declared plugin, its logic is the plugin's
// (plugins/builtin/design/data.ts). These tables are fixed: new columns go into the plugin's manifest.json.
import type { MockPlugin } from "./backend";
import { declaredPlugin, type DeclaredTable } from "./declared";
import { appVersion } from "../core/version";

const tables: DeclaredTable[] = [
      {
        name: "design_nodes", parent: null, channel: true, authored: "author_id",
        columns: {
          channel_id: "bigint", parent_id: "bigint", kind: "text", name: "text", z: "decimal",
          x: "decimal", y: "decimal", width: "decimal", height: "decimal", rotation: "decimal",
          props: "text", url: "text", thumb: "text",
          author_id: "bigint", created_at: "timestamp", deleted: "bool",
        },
      },
      // The page's settings: background is "" for the app theme's, #rrggbb, or "ref:<color id>" for a palette color;
      // palette_id the palette everyone sees (none: the first).
      {
        name: "design_pages", parent: null, channel: true,
        columns: { channel_id: "bigint", name: "text", background: "text", z: "decimal", palette_id: "bigint" },
      },
      // Named colors that layers can use, and palettes that give each color a value.
      {
        name: "design_colors", parent: null, channel: true,
        columns: { channel_id: "bigint", name: "text", z: "decimal", deleted: "bool" },
      },
      {
        name: "design_palettes", parent: null, channel: true,
        columns: { channel_id: "bigint", name: "text", z: "decimal", deleted: "bool" },
      },
      {
        name: "design_color_values", parent: null, channel: true,
        columns: { channel_id: "bigint", palette_id: "bigint", color_id: "bigint", value: "text" },
      },
];

export const design: MockPlugin = declaredPlugin({
  name: "design",
  version: appVersion,
  description: "Design documents: frames, shapes, text and images on an endless canvas.",
  tables,
});
