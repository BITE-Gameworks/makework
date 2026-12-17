// What the built-in plugin and its workspace package (package.ts) share: the view, links, overview, exports and folder
// layout.
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import SheetsView from "./SheetsView";
import { sheetsDisk } from "./disk";
import { sheetsExports } from "./exportProvider";
import { loadWorkbook } from "./data";
import { cellAddress, columnName, FormulaBook, FormulaError } from "./formula";
import packageManifest from "./manifest.json";
import { sheetsOverview } from "./overview";

export const sheetsCore: ClientPlugin = {
  manifest: {
    ...(packageManifest as Pick<PluginManifest, "id" | "name" | "version" | "description" | "author" | "minApp" | "data">),
    icon: "channel-table",
    contributes: {
      channelTypes: [
        { id: "sheets", label: "Sheets", description: "Spreadsheets with formulas, and calendars", icon: "channel-table", loader: "grid" },
      ],
    },
  },
  channelViews: { sheets: solidView(SheetsView) },
  datasets: {
    sheets: {
      rows: {
        label: "Sheet rows (first row as headings)",
        async read({ api, channel }, categories) {
          const workbook = await loadWorkbook(api, channel.id);
          const grids = workbook.filter((sheet) => sheet.mode === "grid");
          categories?.({ sheet: grids.map((sheet) => sheet.name) });
          const book = new FormulaBook(workbook.map(({ id, name }) => ({ id, name })),
            workbook.flatMap((sheet) => sheet.cells.map((cell) => ({ sheetId: sheet.id, row: cell.row, col: cell.col, value: cell.value }))));
          return grids.flatMap((sheet) => {
            const columns = new Map<number, string>();
            const used = new Set(["sheet", "row"]);
            type Row = Record<string, string | number | boolean | null>;
            const rows = new Map<number, Row>();
            for (const cell of [...sheet.cells].sort((a, b) => a.col - b.col)) {
              if (!cell.row || !cell.value) continue;
              let key = columns.get(cell.col);
              if (!key) {
                const base = String(book.get(sheet.id, 0, cell.col) ?? "").trim() || columnName(cell.col);
                key = base;
                for (let i = 2; used.has(key); i++) key = `${base} (${i})`;
                used.add(key);
                columns.set(cell.col, key);
              }
              let row = rows.get(cell.row);
              if (!row) {
                row = Object.create(null) as Row;
                row.sheet = sheet.name;
                row.row = cell.row + 1;
                rows.set(cell.row, row);
              }
              const value = book.get(sheet.id, cell.row, cell.col);
              row[key] = value instanceof Date ? value.toISOString().slice(0, 10) : value instanceof FormulaError ? value.code : value;
            }
            return [...rows.entries()].sort(([a], [b]) => a - b).map(([, row]) => row);
          });
        },
      },
    },
  },
  overview: { sheets: sheetsOverview },
  disk: { sheets: sheetsDisk },
  exports: { sheets: sheetsExports },
  links: {
    sheets: {
      async resolve(target, context) {
        if (target.kind !== "cell") return null;
        const workbook = await loadWorkbook(context.api, context.channel.id);
        const cell = workbook.flatMap((sheet) => sheet.cells).find((row) => row.id === Number(target.id));
        const sheet = workbook.find((row) => row.id === cell?.sheet_id);
        return cell && sheet
          ? { title: `${sheet.name}!${cellAddress(cell.row, cell.col)} ${cell.value}`, icon: "channel-table" }
          : null;
      },
      async search(query, context) {
        const workbook = await loadWorkbook(context.api, context.channel.id);
        const formula = new FormulaBook(workbook.map(({ id, name }) => ({ id, name })),
          workbook.flatMap((sheet) => sheet.cells.map((cell) => ({ sheetId: sheet.id, row: cell.row, col: cell.col, value: cell.value }))));
        return workbook.flatMap((sheet) => sheet.cells.filter((cell) => cell.value.toLowerCase().includes(query)).map((cell) => ({
          kind: "cell", id: cell.id, title: `${sheet.name}!${cellAddress(cell.row, cell.col)} ${cell.value}`,
          detail: String(formula.get(sheet.id, cell.row, cell.col)),
        }))).slice(0, 5);
      },
    },
  },
};
