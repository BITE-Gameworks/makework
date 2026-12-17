// A sheets channel on disk: each sheet's values as Name.csv, and in .sheets/ its formulas, styles and rules for
// reading. Cells changed in a .csv are changed in the sheet (a cell starting with "=" is a formula, and a formula whose
// value wasn't touched stays), new .csv files become sheets, and renaming one renames its sheet.
import { decodeEmoji } from "../../../markdown/emoji";
import { changedInBoth, changedOnlyOnDisk } from "../../diskKit";
import type { PluginClient } from "../../../api/client";
import type { DiskContext, DiskEntry, DiskLayout } from "../../types";
import { csvText, parseCsv } from "../../csv";
import { addSheet, deleteRows, insertRows, renameSheet, setCells, setSheet, type CellChange } from "./data";
import { FormulaBook, type CellValue } from "./formula";
import { matrixBounds, maxMaterializedCells } from "./matrix";

const show = (value: CellValue) => value instanceof Date ? value.toISOString().slice(0, 10) : value == null ? "" : String(value);
const safeName = (value: string) => value.replace(/[\\/:*?"<>|]/g, "-").trim() || "Sheet";
const object = (value: unknown): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(String(value ?? "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
};
const limit = (value: unknown) => (value == null ? null : Number(value));

function layout(context: DiskContext) {
  const workbook = context.rows("sheets", "sheets_sheets").filter((row) => Number(row.channel_id) === context.channel.id)
    .sort((a, b) => Number(a.z) - Number(b.z) || a.id - b.id).map((row) => {
      const cells = context.rows("sheets", "sheets_cells", { column: "sheet_id", ids: [row.id] });
      const rules = context.rows("sheets", "sheets_rules", { column: "sheet_id", ids: [row.id] });
      return {
        id: row.id, name: decodeEmoji(String(row.name ?? "")), grid: row.mode !== "calendar", rows: limit(row.rows), cols: limit(row.cols),
        cells: cells.map((cell) => ({
          row: Number(cell.row), col: Number(cell.col), value: decodeEmoji(String(cell.value ?? "")),
          style: object(cell.style),
        })),
        rules: rules.map((rule) => ({
          id: rule.id, range: String(rule.range ?? ""), kind: String(rule.kind ?? ""), config: object(rule.config),
        })),
        calendar: object(row.calendar),
      };
    });
  const formulas = new FormulaBook(workbook.map(({ id, name }) => ({ id, name })), workbook.flatMap((sheet) =>
    sheet.cells.map((cell) => ({ sheetId: sheet.id, row: cell.row, col: cell.col, value: cell.value }))));
  return workbook.flatMap((sheet) => {
    const { rows, cols } = matrixBounds(sheet.cells);
    // Too big for a file: left out of the readable folder, so one huge sheet doesn't stop the whole folder copy.
    if (rows * cols > maxMaterializedCells) return [];
    const shown = Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_, col) => show(formulas.get(sheet.id, row, col))));
    return [{ ...sheet, shown, file: `${context.name([], `sheet:${sheet.id}`, safeName(sheet.name))}.csv` }];
  });
}

type SheetOnDisk = ReturnType<typeof layout>[number];

const isNumber = (text: string) => text.trim() !== "" && Number.isFinite(Number(text));

// Programs that save a .csv again write numbers and yes/no values their own way.
const sameCell = (a: string, b: string) => a.replaceAll("\r\n", "\n") === b || (isNumber(a) && isNumber(b) && Number(a) === Number(b))
  || (/^(true|false)$/i.test(a) && a.toLowerCase() === b.toLowerCase());

const sameRow = (a: string[], b: string[]) => {
  for (let col = 0; col < Math.max(a.length, b.length); col++) if (!sameCell(a[col] ?? "", b[col] ?? "")) return false;
  return true;
};

// Rows added or taken out in one place move the rows below them, so their formulas and styles move along instead of
// being written over. Returns the rows as the sheet shows them after that.
async function moveRows(api: PluginClient, sheet: SheetOnDisk, rows: string[][]): Promise<string[][]> {
  const before = sheet.shown;
  const added = rows.length - before.length;
  let top = 0;
  while (top < Math.min(before.length, rows.length) && sameRow(before[top], rows[top])) top++;
  let bottom = 0;
  while (bottom < Math.min(before.length, rows.length) - top && sameRow(before[before.length - 1 - bottom], rows[rows.length - 1 - bottom])) bottom++;
  if (!sheet.grid || bottom === 0 || top + bottom < Math.min(before.length, rows.length)) return before;
  if (added > 0) {
    await insertRows(api, sheet.id, top, added);
    return [...before.slice(0, top), ...Array.from({ length: added }, () => []), ...before.slice(top)];
  }
  if (added < 0) {
    await deleteRows(api, sheet.id, top, -added);
    return [...before.slice(0, top), ...before.slice(top - added)];
  }
  return before;
}

async function makeRoom(api: PluginClient, sheet: { id: number; rows: number | null; cols: number | null }, rows: string[][]) {
  const cols = Math.max(0, ...rows.map((row) => row.length));
  const settings = {
    ...(sheet.rows !== null && rows.length > sheet.rows ? { rows: rows.length } : {}),
    ...(sheet.cols !== null && cols > sheet.cols ? { cols } : {}),
  };
  if (Object.keys(settings).length) await setSheet(api, sheet.id, settings);
}

function changedCells(before: string[][], after: string[][]): CellChange[] {
  const changes: CellChange[] = [];
  for (let row = 0; row < Math.max(before.length, after.length); row++)
    for (let col = 0; col < Math.max(before[row]?.length ?? 0, after[row]?.length ?? 0); col++) {
      const value = after[row]?.[col] ?? "";
      if (!sameCell(before[row]?.[col] ?? "", value)) changes.push({ row, col, value: value === "" ? null : value });
    }
  return changes;
}

const nameOf = (path: string[]) => path.at(-1)!.replace(/\.csv$/i, "");

export const sheetsDisk: DiskLayout = {
  about: "Each sheet as `Name.csv`, its values. Cells changed there are changed in the sheet: write a formula as `=SUM(B2:B9)`; a formula whose value you leave alone stays. New `.csv` files become sheets, and renaming a file renames its sheet. `.sheets/Name.json` lists formulas, styles and rules for reading; edits there are not taken back.",
  entries(context): DiskEntry[] {
    return layout(context).flatMap((sheet): DiskEntry[] => [
      { path: [sheet.file], text: csvText(sheet.shown) },
      {
        path: [".sheets", `${context.name([".sheets"], `sheet:${sheet.id}`, safeName(sheet.name))}.json`],
        text: JSON.stringify({
          id: sheet.id, name: sheet.name, formulas: sheet.cells.filter((cell) => cell.value.startsWith("="))
            .map(({ row, col, value }) => ({ row, col, value })),
          styles: sheet.cells.filter((cell) => Object.keys(cell.style).length)
            .map(({ row, col, style }) => ({ row, col, style })),
          rules: sheet.rules, calendar: sheet.calendar,
        }, null, 2),
      },
    ]);
  },

  async apply(changes, context) {
    const api = context.api("sheets");
    const byFile = new Map(layout(context).map((sheet) => [sheet.file.toLowerCase(), sheet]));
    for (const change of changes) {
      try {
        if (change.path[0].toLowerCase() === ".sheets") {
          context.problem(change, "Only the .csv files are read back.");
          continue;
        }
        if (change.path.length !== 1 || !/\.csv$/i.test(change.path[0])) continue;
        const sheet = byFile.get((change.kind === "moved" ? change.from!.join("/") : change.path[0]).toLowerCase());
        if (change.kind === "moved" && sheet) {
          await renameSheet(api, sheet.id, nameOf(change.path));
          await context.adopt(change, undefined, true);
          continue;
        }
        if (change.text === undefined) throw new Error("Too big to read as a sheet.");
        const rows = parseCsv(change.text);
        if (!sheet) {
          const { id } = await addSheet(api, context.channel.id, nameOf(change.path));
          await makeRoom(api, { id, rows: 0, cols: 0 }, rows);
          await setCells(api, id, changedCells([], rows));
        } else {
          if (!(await changedOnlyOnDisk(change, csvText(sheet.shown)))) throw new Error(changedInBoth);
          const before = await moveRows(api, sheet, rows);
          await makeRoom(api, sheet, rows);
          await setCells(api, sheet.id, changedCells(before, rows));
        }
        await context.adopt(change, undefined, true);
      } catch (e) {
        context.problem(change, (e as Error).message);
      }
    }
  },
};
