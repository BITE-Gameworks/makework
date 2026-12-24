import * as XLSX from "@e965/xlsx";
import type { PluginClient } from "../../../api/client";
import { addSheet, setCells, setSheet, tables, type WorkbookSheet } from "./data";
import { FormulaBook, FormulaError, type CellValue } from "./formula";

export interface ImportedSheet {
  name: string;
  rows: number;
  cols: number;
  cells: { row: number; col: number; value: string }[];
}

const maxImportBytes = 25 * 1024 * 1024;
const maxImportCells = 50_000;
const maxImportRows = 100_000;
const maxImportCols = 1_000;

export async function importSheets(api: PluginClient, channelId: number, file: Blob, name: string) {
  if (file.size > maxImportBytes) throw new Error("Import files must be 25 MB or smaller.");
  const sheets = await api.read(tables.sheets, { channel_id: channelId });
  const imported = importWorkbook(new Uint8Array(await file.arrayBuffer()), name, sheets.map((row) => String(row.name)));
  let firstId: number | undefined;
  for (const incoming of imported) {
    const { id } = await addSheet(api, channelId, incoming.name);
    firstId ??= id;
    if (incoming.rows > 1000 || incoming.cols > 26) await setSheet(api, id, { rows: Math.max(1000, incoming.rows), cols: Math.max(26, incoming.cols) });
    for (let start = 0; start < incoming.cells.length; start += 400) {
      await setCells(api, id, incoming.cells.slice(start, start + 400));
    }
  }
  return firstId;
}

export function importWorkbook(bytes: Uint8Array, fileName: string, existingNames: string[]): ImportedSheet[] {
  if (bytes.byteLength > maxImportBytes) throw new Error("Import files must be 25 MB or smaller.");
  const book = XLSX.read(bytes, { type: "array", cellDates: true });
  if (!book.SheetNames.length) throw new Error("The selected file contains no worksheets.");
  const names = new Set(existingNames.map((name) => name.toLocaleLowerCase()));
  let totalCells = 0;
  return book.SheetNames.map((sourceName) => {
    const worksheet = book.Sheets[sourceName];
    const ref = worksheet["!ref"];
    const range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
    const rows = range.e.r + 1;
    const cols = range.e.c + 1;
    if (rows > maxImportRows || cols > maxImportCols)
      throw new Error(`Worksheet "${sourceName}" exceeds the import limit of ${maxImportRows.toLocaleString()} rows and ${maxImportCols.toLocaleString()} columns.`);
    // Calendars keep each day in the row of its date, so the filled cells count, not the area they span.
    const filled = Object.keys(worksheet).filter((address) => !address.startsWith("!"));
    totalCells += filled.length;
    if (totalCells > maxImportCells)
      throw new Error(`The workbook exceeds the import limit of ${maxImportCells.toLocaleString()} cells.`);
    const name = uniqueSheetName(/\.csv$/i.test(fileName) ? fileName.slice(0, -4) : sourceName, names);
    const cells: ImportedSheet["cells"] = [];
    for (const address of filled) {
      const cell = worksheet[address];
      // A formula can come without its result.
      if (typeof cell.f !== "string" && (cell.v === undefined || cell.v === null)) continue;
      const { r: row, c: col } = XLSX.utils.decode_cell(address);
      const value = typeof cell.f === "string"
        ? `=${cell.f}`
        : cell.v instanceof Date
          ? cell.v.toISOString().slice(0, 10)
          : String(cell.v);
      if (value !== "") cells.push({ row, col, value });
    }
    return { name, rows, cols, cells };
  });
}

export type SheetFileFormat = "xlsx" | "xls" | "ods" | "csv";

export function exportWorkbook(sheets: WorkbookSheet[], format: SheetFileFormat, currentId: number): Blob {
  const selected = sheets.find((sheet) => sheet.id === currentId) ?? sheets[0];
  if (!selected) throw new Error("There is no sheet to export.");
  const exported = format === "csv" ? [selected] : sheets;
  const formulas = new FormulaBook(sheets.map(({ id, name }) => ({ id, name })), sheets.flatMap((sheet) =>
    sheet.cells.map(({ row, col, value }) => ({ sheetId: sheet.id, row, col, value }))));
  const book = XLSX.utils.book_new();
  for (const sheet of exported) {
    const cellRows = sheet.cells.reduce((max, cell) => Math.max(max, cell.row + 1), 1);
    const cellCols = sheet.cells.reduce((max, cell) => Math.max(max, cell.col + 1), 1);
    const rows: (string | null)[][] = Array.from({ length: cellRows }, () => new Array<string | null>(cellCols).fill(null));
    for (const cell of sheet.cells) rows[cell.row][cell.col] = cell.value;
    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    for (const cell of sheet.cells) {
      if (!cell.value.startsWith("=")) continue;
      const address = XLSX.utils.encode_cell({ r: cell.row, c: cell.col });
      worksheet[address] = formulaCell(cell.value.slice(1), formulas.get(sheet.id, cell.row, cell.col));
    }
    XLSX.utils.book_append_sheet(book, worksheet, sheet.name.slice(0, 31) || "Sheet");
  }
  if (format === "csv")
    return new Blob([XLSX.utils.sheet_to_csv(book.Sheets[book.SheetNames[0]])], { type: "text/csv;charset=utf-8" });
  const data = XLSX.write(book, { bookType: format, type: "array" });
  return new Blob([data], { type: mimeType(format) });
}

// A formula with its result: some formats keep only the result, and programs show it until they calculate.
function formulaCell(f: string, result: CellValue): XLSX.CellObject {
  if (result instanceof FormulaError) return { t: "s", f, v: result.code };
  if (result instanceof Date) return { t: "d", f, v: result };
  if (typeof result === "boolean") return { t: "b", f, v: result };
  return typeof result === "number" ? { t: "n", f, v: result } : { t: "s", f, v: result ?? "" };
}

export function safeWorkbookName(name: string): string {
  return name.trim().replace(/[/\\:*?"<>|]/g, "_") || "Workbook";
}

function uniqueSheetName(source: string, names: Set<string>): string {
  const base = source.replace(/[\\/*?:[\]]/g, " ").trim().slice(0, 31) || "Sheet";
  let name = base;
  let suffix = 2;
  while (names.has(name.toLocaleLowerCase())) {
    const ending = ` (${suffix++})`;
    name = `${base.slice(0, 31 - ending.length)}${ending}`;
  }
  names.add(name.toLocaleLowerCase());
  return name;
}

function mimeType(format: Exclude<SheetFileFormat, "csv">): string {
  return format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    : format === "xls" ? "application/vnd.ms-excel"
      : "application/vnd.oasis.opendocument.spreadsheet";
}
