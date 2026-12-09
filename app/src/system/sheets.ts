// Spreadsheets: sheets in a channel, their non-empty cells and their validation and formatting rules. Cells and rules
// belong to a sheet (the policy finds their channel through it, and keeps locked sheets locked).
// A packaged built-in (system/packaged.ts): served like a declared plugin, its logic is the plugin's
// (plugins/builtin/sheets/data.ts). These tables are fixed: new columns go into the plugin's manifest.json.
import type { MockPlugin } from "./backend";
import { declaredPlugin, type DeclaredTable } from "./declared";
import { appVersion } from "../core/version";

const tables: DeclaredTable[] = [
      {
        name: "sheets_sheets", parent: null, channel: true,
        columns: {
          channel_id: "bigint", name: "text", color: "text", z: "decimal", rows: "int", cols: "int", mode: "text", calendar: "text",
          locked: "bool", frozen_rows: "int", frozen_cols: "int", col_widths: "text", row_heights: "text",
        },
      },
      {
        name: "sheets_cells", parent: "sheets_sheets", authored: "author_id",
        columns: { sheet_id: "bigint", row: "int", col: "int", value: "text", style: "text", author_id: "bigint", updated_at: "timestamp" },
      },
      {
        name: "sheets_rules", parent: "sheets_sheets",
        columns: { sheet_id: "bigint", range: "text", kind: "text", config: "text" },
      },
];

export const sheets: MockPlugin = declaredPlugin({
  name: "sheets",
  version: appVersion,
  description: "Spreadsheets with formulas, formatting, validation rules and calendar mode.",
  tables,
});
