// Docs channels, a tree of markdown pages. Pages hold sub-pages through parent_id.
// A page's text is a Yjs document kept as updates (base64), so members can type at once and every copy merges to
// the same text; body is a plain copy of the latest text for lists, search and exports.
// A packaged built-in (system/packaged.ts): served like a declared plugin, its logic is the plugin's
// (plugins/builtin/docs/data.ts). These tables are fixed: new columns go into the plugin's manifest.json.
import type { MockPlugin } from "./backend";
import { declaredPlugin, type DeclaredTable } from "./declared";
import { appVersion } from "../core/version";

const tables: DeclaredTable[] = [
  {
    name: "docs_pages", parent: null, channel: true, authored: "author_id",
    columns: {
      channel_id: "bigint", parent_id: "bigint", title: "text", body: "text", z: "decimal",
      author_id: "bigint", created_at: "timestamp", updated_by: "bigint", updated_at: "timestamp", deleted: "bool",
    },
  },
  {
    name: "docs_updates", parent: null, channel: true, authored: "author_id",
    columns: { channel_id: "bigint", page_id: "bigint", data: "text", author_id: "bigint", created_at: "timestamp" },
  },
];

export const docs: MockPlugin = declaredPlugin({
  name: "docs",
  version: appVersion,
  description: "Docs: markdown pages in a tree.",
  tables,
});
