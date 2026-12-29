// Cells on the clipboard: as text for other programs, and with their formulas and styles for sheets here.
import type { CellStyle } from "./data";

export const cellsMime = "application/x-makework-cells";

export interface ClipCell { value: string | null; style: CellStyle | null }
// `cut`: the cells moved here instead of being copied.
// `id` tells one copy from another, and `sheet` where it was made.
export interface CellClip { id: string; sheet: number; row: number; col: number; cut: boolean; cells: ClipCell[][] }
interface Area { top: number; left: number; bottom: number; right: number }
export interface CellChange { row: number; col: number; value: string | null; style?: CellStyle | null }

const quoted = (text: string) => (/[\t\n\r"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
export const cellsText = (rows: string[][]): string => rows.map((row) => row.map(quoted).join("\t")).join("\n");

// The cells in text from a spreadsheet: tabs between cells, lines between rows, and quotes around cells holding those.
export function textCells(text: string): string[][] {
  const rows: string[][] = [[]];
  const source = text.replaceAll("\r\n", "\n").replace(/\n$/, "");
  for (let i = 0; i <= source.length;) {
    let cell = "";
    // Quotes that don't close around a whole cell are part of its text.
    const whole = source[i] === '"' ? /^"((?:[^"]|"")*)"(?=[\t\n]|$)/.exec(source.slice(i)) : null;
    if (whole) {
      cell = whole[1]!.replaceAll('""', '"');
      i += whole[0].length;
    } else {
      const start = i;
      while (i < source.length && source[i] !== "\t" && source[i] !== "\n") i++;
      cell = source.slice(start, i);
    }
    rows.at(-1)!.push(cell);
    if (i >= source.length) break;
    if (source[i++] === "\n") rows.push([]);
  }
  return rows;
}

const letters = (col: number): string => (col < 0 ? "" : letters(Math.floor(col / 26) - 1) + String.fromCodePoint(65 + (col % 26)));
const colOf = (name: string) => [...name.toUpperCase()].reduce((n, char) => n * 26 + char.charCodeAt(0) - 64, 0) - 1;

const reference = String.raw`(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*)`;
// Texts and quoted sheet names, then references that aren't part of a longer word or a function's name.
const references = new RegExp(String.raw`"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\w.$])${reference}(?::${reference})?(?![\w.(!])`, "g");

// A formula as it reads after it was copied that many rows down and columns to the right: only $ keeps a reference.
// With `cut`, the cells in that area moved: references to them follow, all others stay.
export function movedFormula(formula: string, rows: number, cols: number, cut?: Area): string {
  if (!formula.startsWith("=") || (!rows && !cols)) return formula;
  return formula.replace(references, (...found) => {
    const all = found[0] as string;
    const parts = found.slice(1, 9) as (string | undefined)[];
    if (parts[1] === undefined) return all;
    const ends = [parts.slice(0, 4), parts.slice(4, 8)].filter((end) => end[1] !== undefined) as string[][];
    if (cut) {
      const elsewhere = formula[(found[9] as number) - 1] === "!";
      const inside = ends.every(([, col, , row]) => colOf(col!) >= cut.left && colOf(col!) <= cut.right && Number(row) > cut.top && Number(row) <= cut.bottom + 1);
      if (elsewhere || !inside) return all;
    }
    const moved = ends.map(([colFixed, col, rowFixed, row]) => {
      const toCol = colFixed && !cut ? colOf(col!) : colOf(col!) + cols;
      const toRow = rowFixed && !cut ? Number(row) : Number(row) + rows;
      return toCol < 0 || toRow < 1 ? null : `${colFixed}${letters(toCol)}${rowFixed}${toRow}`;
    });
    return moved.includes(null) ? "#REF!" : moved.join(":");
  });
}

// Cells copied here, or null for anything else.
export function readClip(text: string): CellClip | null {
  try {
    const clip = JSON.parse(text) as CellClip | null;
    return clip && Array.isArray(clip.cells) && clip.cells.length && clip.cells.every((row) => Array.isArray(row) && row.length) ? clip : null;
  } catch { return null; }
}

function tiles(cells: unknown[][], to: Area) {
  const height = cells.length;
  const width = cells.reduce((most, row) => Math.max(most, row.length), 1);
  const times = (size: number, one: number) => (size % one === 0 ? size / one : 1);
  return { height, width, down: times(to.bottom - to.top + 1, height), across: times(to.right - to.left + 1, width) };
}

// The other formulas of a sheet once cut cells were put down at `to`: what referred to the cells follows them.
export function followCut(cells: { row: number; col: number; value: string | null }[], clip: CellClip, to: { row: number; col: number }): CellChange[] {
  const { height, width } = tiles(clip.cells, { top: 0, left: 0, bottom: 0, right: 0 });
  const area = { top: clip.row, left: clip.col, bottom: clip.row + height - 1, right: clip.col + width - 1 };
  return cells.flatMap(({ row, col, value }) => {
    const moved = value && movedFormula(value, to.row - clip.row, to.col - clip.col, area);
    const pastedOver = row >= to.row && row < to.row + height && col >= to.col && col < to.col + width;
    return moved && moved !== value && !pastedOver ? [{ row, col, value: moved }] : [];
  });
}

// How many cells pasting there fills.
export function pastedSize(cells: unknown[][], to: Area): number {
  const { height, width, down, across } = tiles(cells, to);
  return height * width * down * across;
}

// What pasting changes: from the top left of the selected area, again and again when it holds the cells several times.
export function pastedCells(cells: ClipCell[][] | string[][], to: Area, from?: Pick<CellClip, "row" | "col" | "cut">): CellChange[] {
  const { height, width, down, across } = tiles(cells, to);
  const area = from?.cut ? { top: from.row, left: from.col, bottom: from.row + height - 1, right: from.col + width - 1 } : undefined;
  const changes: CellChange[] = [];
  for (let y = 0; y < down * height; y++) for (let x = 0; x < across * width; x++) {
    const cell = cells[y % height]![x % width];
    if (cell === undefined) continue;
    const at = { row: to.top + y, col: to.left + x };
    if (typeof cell === "string") changes.push({ ...at, value: cell || null });
    else {
      const source = from && { row: from.row + (y % height), col: from.col + (x % width) };
      const value = cell.value && source ? movedFormula(cell.value, at.row - source.row, at.col - source.col, area) : cell.value;
      changes.push({ ...at, value: value || null, style: cell.style });
    }
  }
  return changes;
}
