// What the built-in plugin and its workspace package (package.ts) share: the view, links, overview, exports and folder
// layout.
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import SheetsView from "./SheetsView";
import { sheetsDisk } from "./disk";
import { sheetsExports } from "./exportProvider";
import { loadWorkbook } from "./data";
import { cellAddress, FormulaBook } from "./formula";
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
