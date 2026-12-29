// What members do in a sheets channel, as plain table reads and writes (decision 0058): the checks here run on the
// device making the change, and the policy keeps locked sheets locked.
import { ShownError, type PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { decodeEmoji, encodeEmoji } from "../../../markdown/emoji";
import { Changes } from "../../batch";
import { createLive } from "../../live";
import { renameReferences, shiftReferences } from "./shift";

type Row = Record<string, ApiValue>;

export const tables = { sheets: "sheets_sheets", cells: "sheets_cells", rules: "sheets_rules" } as const;
const maxCoordinate = 1_000_000;
// Changes per commit: a declared plugin's batch takes up to 1000.
const commitSize = 1000;

// Sizes of rows and columns nobody resized, in px.
export const rowHeight = 28;
export const colWidth = 128;

export interface Sheet {
  id: number;
  channel_id: number;
  name: string;
  color: string;
  locked: boolean;
  z: number;
  rows: number | null;
  cols: number | null;
  mode: "grid" | "calendar";
  calendar: Record<string, unknown>;
  frozen_rows: number;
  frozen_cols: number;
  col_widths: Record<number, number>;
  row_heights: Record<number, number>;
}

export interface SheetCell {
  id: number;
  sheet_id: number;
  row: number;
  col: number;
  value: string;
  style: CellStyle;
  author_id: number;
  updated_at: string;
}

export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  background?: string;
  align?: "left" | "center" | "right";
  verticalAlign?: "top" | "middle" | "bottom";
  format?: "number" | "percent" | "currency" | "date";
  currency?: string;
}

export interface SheetRule {
  id: number;
  sheet_id: number;
  range: string;
  kind: "dropdown" | "number" | "date" | "checkbox" | "conditional";
  config: Record<string, unknown>;
}

export interface WorkbookSheet extends Sheet {
  cells: SheetCell[];
  rules: SheetRule[];
}

const obj = (value: unknown): Record<string, unknown> => {
  try {
    const result = JSON.parse(String(value ?? "{}"));
    return result && typeof result === "object" && !Array.isArray(result) ? result : {};
  } catch {
    return {};
  }
};

const number = (value: ApiValue | undefined) => value == null ? null : Number(value);

function toSheet(row: Record<string, ApiValue>): Sheet {
  return {
    id: Number(row.id), channel_id: Number(row.channel_id), name: decodeEmoji(String(row.name ?? "")), color: String(row.color ?? ""), z: Number(row.z),
    locked: row.locked === true, rows: number(row.rows), cols: number(row.cols), mode: row.mode === "calendar" ? "calendar" : "grid",
    calendar: obj(row.calendar), frozen_rows: Number(row.frozen_rows ?? 0), frozen_cols: Number(row.frozen_cols ?? 0),
    col_widths: obj(row.col_widths) as Record<number, number>, row_heights: obj(row.row_heights) as Record<number, number>,
  };
}

function toCell(row: Record<string, ApiValue>): SheetCell {
  return {
    id: Number(row.id), sheet_id: Number(row.sheet_id), row: Number(row.row), col: Number(row.col),
    value: decodeEmoji(String(row.value ?? "")), style: obj(row.style) as CellStyle,
    author_id: Number(row.author_id), updated_at: String(row.updated_at ?? ""),
  };
}

function toRule(row: Record<string, ApiValue>): SheetRule {
  return {
    id: Number(row.id), sheet_id: Number(row.sheet_id), range: String(row.range ?? ""),
    kind: String(row.kind ?? "dropdown") as SheetRule["kind"], config: obj(row.config),
  };
}

export async function loadWorkbook(api: PluginClient, channelId: number): Promise<WorkbookSheet[]> {
  const rows = (await api.read(tables.sheets, { channel_id: channelId })).sort((a, b) => Number(a.z) - Number(b.z) || Number(a.id) - Number(b.id));
  return Promise.all(rows.map(async (row) => {
    const sheet = toSheet(row);
    const [cells, rules] = await Promise.all([api.read(tables.cells, { sheet_id: sheet.id }), api.read(tables.rules, { sheet_id: sheet.id })]);
    return { ...sheet, cells: cells.map(toCell), rules: rules.map(toRule) };
  }));
}

export const createWorkbook = (api: PluginClient, channelId: number) =>
  createLive<WorkbookSheet[]>(api, [], () => channelId, () => loadWorkbook(api, channelId));

// Many changes, sent as commits of up to `commitSize`; one commit when they fit.
class Commits {
  private readonly list: Changes[] = [new Changes()];
  private count = 0;

  private get current(): Changes {
    if (this.count === commitSize) {
      this.list.push(new Changes());
      this.count = 0;
    }
    this.count++;
    return this.list[this.list.length - 1];
  }

  update(table: string, values: Row, where: Row) { this.current.update(table, values, where); }
  delete(table: string, where: Row) { this.current.delete(table, where); }
  insert(table: string, values: Row) { this.current.insert(table, values); }

  async send(api: PluginClient) {
    for (const changes of this.list) await changes.send(api);
  }
}

async function sheetRow(api: PluginClient, id: number): Promise<Row> {
  const [row] = await api.read(tables.sheets, { id });
  if (!row) throw new ShownError("That sheet no longer exists.");
  return row;
}

function integer(value: unknown, what: string, min = 0, max = maxCoordinate): number {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isInteger(n) || n < min || n > max) throw new ShownError(`${what} must be an integer from ${min} to ${max}.`);
  return n;
}

function sheetName(value: string): string {
  const result = value.trim();
  if (!result || result.length > 100) throw new ShownError("Sheet names are 1 to 100 characters.");
  return encodeEmoji(result);
}

// Formulas find a sheet by its name in any case.
const sameName = (a: unknown, b: string) => String(a).toLowerCase() === b.toLowerCase();

async function checkUniqueName(api: PluginClient, channelId: number, name: string, except?: number) {
  if ((await api.read(tables.sheets, { channel_id: channelId })).some((s) => Number(s.id) !== except && sameName(s.name, name)))
    throw new ShownError("A sheet with that name already exists.");
}

const styleKeys = new Set(["bold", "italic", "underline", "strike", "color", "background", "align", "verticalAlign", "format", "currency"]);

function checkStyle(style: Record<string, unknown>): Record<string, unknown> {
  const unknown = Object.keys(style).find((key) => !styleKeys.has(key));
  if (unknown) throw new ShownError(`Unknown cell style '${unknown}'.`);
  for (const key of ["bold", "italic", "underline", "strike"])
    if (style[key] !== undefined && typeof style[key] !== "boolean") throw new ShownError(`${key} must be a boolean.`);
  for (const key of ["color", "background"])
    if (style[key] !== undefined && style[key] !== "" && !/^#[0-9a-f]{6}$/i.test(String(style[key]))) throw new ShownError(`${key} must be a hex color.`);
  if (style.align !== undefined && !["left", "center", "right"].includes(String(style.align))) throw new ShownError("align must be left, center or right.");
  if (style.verticalAlign !== undefined && !["top", "middle", "bottom"].includes(String(style.verticalAlign)))
    throw new ShownError("verticalAlign must be top, middle or bottom.");
  if (style.format !== undefined && !["number", "percent", "currency", "date"].includes(String(style.format)))
    throw new ShownError("format must be number, percent, currency or date.");
  if (style.currency !== undefined) {
    if (typeof style.currency !== "string" || !/^[A-Z]{3}$/.test(style.currency)) throw new ShownError("currency must be a three-letter ISO currency code.");
    if (typeof Intl.supportedValuesOf === "function" && !Intl.supportedValuesOf("currency").includes(style.currency))
      throw new ShownError(`'${style.currency}' is not a supported currency code.`);
  }
  return style;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function rangeBounds(value: string) {
  const range = value.toUpperCase().replaceAll("$", "");
  const match = /^([A-Z]{1,3})([1-9]\d*)(?::([A-Z]{1,3})([1-9]\d*))?$/.exec(range);
  if (!match) throw new ShownError("range must look like A1 or A1:C20.");
  const col = (label: string) => [...label].reduce((n, char) => n * 26 + char.charCodeAt(0) - 64, 0) - 1;
  return {
    value: range,
    top: Math.min(Number(match[2]) - 1, Number(match[4] ?? match[2]) - 1),
    bottom: Math.max(Number(match[2]) - 1, Number(match[4] ?? match[2]) - 1),
    left: Math.min(col(match[1]), col(match[3] ?? match[1])),
    right: Math.max(col(match[1]), col(match[3] ?? match[1])),
  };
}

function checkAddress(row: number, col: number, sheet: Row) {
  if (sheet.mode === "calendar" && col === 0) return;
  if ((sheet.rows != null && row >= Number(sheet.rows)) || (sheet.cols != null && col >= Number(sheet.cols)))
    throw new ShownError("That cell is outside this sheet's size limits.");
}

function calendarText(calendar: Record<string, unknown>): string {
  if (!isObject(calendar)) throw new ShownError("calendar must be a JSON object.");
  const { firstWeekday, itemsPerDay, month } = calendar;
  if (firstWeekday !== undefined && (!Number.isInteger(firstWeekday) || Number(firstWeekday) < 0 || Number(firstWeekday) > 6))
    throw new ShownError("firstWeekday must be an integer from 0 to 6.");
  if (itemsPerDay !== undefined && (!Number.isInteger(itemsPerDay) || Number(itemsPerDay) < 1 || Number(itemsPerDay) > 20))
    throw new ShownError("itemsPerDay must be an integer from 1 to 20.");
  if (month !== undefined && (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) throw new ShownError("month must use YYYY-MM format.");
  if (calendar.cellStyle !== undefined) {
    if (!isObject(calendar.cellStyle)) throw new ShownError("style must be a JSON object.");
    checkStyle(calendar.cellStyle);
  }
  return JSON.stringify(calendar);
}

export async function addSheet(api: PluginClient, channelId: number, name: string): Promise<{ id: number }> {
  const stored = sheetName(name);
  const siblings = await api.read(tables.sheets, { channel_id: channelId });
  if (siblings.some((s) => sameName(s.name, stored))) throw new ShownError("A sheet with that name already exists.");
  return { id: await api.insert(tables.sheets, {
    channel_id: channelId, name: stored, z: Math.max(0, ...siblings.map((s) => Number(s.z) || 0)) + 1, color: "", rows: 1000, cols: 26,
    mode: "grid", calendar: JSON.stringify({ itemsPerDay: 4 }), locked: false, frozen_rows: 0, frozen_cols: 0, col_widths: "{}", row_heights: "{}",
  }) };
}

export async function renameSheet(api: PluginClient, sheetId: number, name: string): Promise<void> {
  const row = await sheetRow(api, sheetId);
  const stored = sheetName(name);
  await checkUniqueName(api, Number(row.channel_id), stored, sheetId);
  const commits = new Commits();
  await followName(api, commits, row, stored);
  commits.update(tables.sheets, { name: stored }, { id: sheetId });
  await commits.send(api);
}

// The formulas that name a sheet, changed to its new name.
async function followName(api: PluginClient, commits: Commits, sheet: Row, name: string): Promise<void> {
  if (sheet.name === name) return;
  const renamed = new Map([[String(sheet.name).toLowerCase(), name]]);
  for (const other of await api.read(tables.sheets, { channel_id: Number(sheet.channel_id) }))
    for (const cell of await api.read(tables.cells, { sheet_id: Number(other.id) })) {
      const before = String(cell.value ?? "");
      const value = renameReferences(before, renamed);
      if (value === before) continue;
      if (other.locked) throw new ShownError(`${String(other.name)} is locked and has formulas that name this sheet. Unlock it first.`);
      commits.update(tables.cells, { value }, { id: Number(cell.id) });
    }
}

export async function moveSheet(api: PluginClient, sheetId: number, z: number): Promise<void> {
  await api.update(tables.sheets, { z }, { id: Number((await sheetRow(api, sheetId)).id) });
}

// With its cells and rules. A channel keeps at least one sheet.
export async function deleteSheet(api: PluginClient, sheetId: number): Promise<void> {
  const row = await sheetRow(api, sheetId);
  if ((await api.read(tables.sheets, { channel_id: Number(row.channel_id) })).length < 2) throw new ShownError("A sheets channel must keep at least one sheet.");
  const changes = new Changes();
  changes.delete(tables.cells, { sheet_id: sheetId });
  changes.delete(tables.rules, { sheet_id: sheetId });
  changes.delete(tables.sheets, { id: sheetId });
  await changes.send(api);
}

export interface SheetSettings {
  name?: string;
  color?: string;
  rows?: number | null;
  cols?: number | null;
  mode?: Sheet["mode"];
  calendar?: Record<string, unknown>;
  locked?: boolean;
  frozen_rows?: number;
  frozen_cols?: number;
  col_widths?: Record<number, number>;
  row_heights?: Record<number, number>;
}

// null rows or cols: no limit.
export async function setSheet(api: PluginClient, sheetId: number, settings: SheetSettings): Promise<void> {
  const row = await sheetRow(api, sheetId);
  const values: Row = {};
  const moves: { id: number; row: number }[] = [];
  const cells = await api.read(tables.cells, { sheet_id: sheetId });
  if (settings.name !== undefined) {
    values.name = sheetName(settings.name);
    await checkUniqueName(api, Number(row.channel_id), values.name, sheetId);
  }
  if (settings.color !== undefined) {
    if (settings.color && !/^#[0-9a-f]{6}$/i.test(settings.color)) throw new ShownError("Sheet color must be a hex color or empty.");
    values.color = settings.color.toLowerCase();
  }
  if (settings.rows !== undefined) values.rows = settings.rows === null ? null : integer(settings.rows, "rows", 1);
  if (settings.cols !== undefined) values.cols = settings.cols === null ? null : integer(settings.cols, "cols", 1);
  if (settings.mode !== undefined) {
    if (!["grid", "calendar"].includes(settings.mode)) throw new ShownError("mode is 'grid' or 'calendar'.");
    values.mode = settings.mode;
  }
  if (settings.locked !== undefined) values.locked = !!settings.locked;
  if (settings.calendar !== undefined) {
    const next = calendarText(settings.calendar);
    const before = Number((JSON.parse(String(row.calendar ?? "{}")) as Record<string, unknown>).itemsPerDay ?? 4);
    const after = Number(settings.calendar.itemsPerDay ?? 4);
    // A calendar keeps its items in column 0, itemsPerDay rows a day: moving to another count keeps each in its day.
    if (row.mode === "calendar" && before !== after) {
      for (const cell of cells.filter((c) => Number(c.col) === 0)) {
        const day = Math.floor(Number(cell.row) / before);
        const slot = Number(cell.row) % before;
        if (slot >= after) {
          if (String(cell.value ?? "") !== "" || String(cell.style ?? "{}") !== "{}")
            throw new ShownError("Clear or move items from the extra daily slots before reducing cells per day.");
          continue;
        }
        const next = day * after + slot;
        if (next > maxCoordinate) throw new ShownError("That calendar setting would exceed the cell coordinate limit.");
        if (next !== Number(cell.row)) moves.push({ id: Number(cell.id), row: next });
      }
    }
    values.calendar = next;
  }
  for (const key of ["frozen_rows", "frozen_cols"] as const)
    if (settings[key] !== undefined) values[key] = integer(settings[key], key, 0, 100_000);
  for (const [key, min, max] of [["col_widths", 48, 600], ["row_heights", 20, 200]] as const) {
    const dimensions = settings[key];
    if (dimensions === undefined) continue;
    for (const [index, size] of Object.entries(dimensions)) {
      if (!/^(0|[1-9]\d*)$/.test(index) || Number(index) > maxCoordinate) throw new ShownError(`${key} keys must be nonnegative row or column indexes.`);
      if (!Number.isFinite(Number(size)) || Number(size) < min || Number(size) > max) throw new ShownError(`${key} values must be between ${min} and ${max}.`);
    }
    values[key] = JSON.stringify(dimensions);
  }
  const rows = values.rows !== undefined ? values.rows : row.rows;
  const cols = values.cols !== undefined ? values.cols : row.cols;
  const mode = values.mode ?? row.mode;
  if (values.rows !== undefined && mode !== "calendar" && rows != null && cells.some((c) => Number(c.row) >= Number(rows)))
    throw new ShownError("The row limit can't exclude existing cells.");
  if (values.cols !== undefined && cols != null && cells.some((c) => Number(c.col) >= Number(cols)))
    throw new ShownError("The column limit can't exclude existing cells.");
  const commits = new Commits();
  if (values.name !== undefined) await followName(api, commits, row, String(values.name));
  for (const move of moves) commits.update(tables.cells, { row: move.row }, { id: move.id });
  if (Object.keys(values).length) commits.update(tables.sheets, values, { id: sheetId });
  await commits.send(api);
}

export interface CellChange {
  row: number;
  col: number;
  value?: string | null;
  style?: CellStyle | null;
}

function checkRules(rules: Row[], row: number, col: number, value: string) {
  for (const rule of rules) {
    const range = rangeBounds(String(rule.range));
    if (row < range.top || row > range.bottom || col < range.left || col > range.right) continue;
    const config = JSON.parse(String(rule.config)) as Record<string, unknown>;
    const at = `cell ${row + 1}, ${col + 1}`;
    if (rule.kind === "dropdown" && !((config.options as unknown[]) ?? []).some((option) =>
      String(isObject(option) && "value" in option ? option.value : option) === value))
      throw new ShownError(`Choose one of the dropdown options for ${at}.`);
    if (rule.kind === "number") {
      const n = Number(value);
      if (!Number.isFinite(n) || (config.min !== undefined && n < Number(config.min)) || (config.max !== undefined && n > Number(config.max)))
        throw new ShownError(`That value is outside the number rule for ${at}.`);
    }
    if (rule.kind === "date" && (Number.isNaN(Date.parse(value)) || !/^\d{4}-\d{2}-\d{2}$/.test(value))) throw new ShownError(`That is not a date for ${at}.`);
    if (rule.kind === "checkbox" && !["true", "false", "1", "0"].includes(value.toLowerCase())) throw new ShownError(`That is not a checkbox value for ${at}.`);
  }
}

// null clears a field; a cell with neither value nor style is removed.
export async function setCells(api: PluginClient, sheetId: number, changes: CellChange[]): Promise<void> {
  const sheet = await sheetRow(api, sheetId);
  const [cells, rules] = await Promise.all([api.read(tables.cells, { sheet_id: sheetId }), api.read(tables.rules, { sheet_id: sheetId })]);
  const byAddress = new Map(cells.map((cell) => [`${cell.row}:${cell.col}`, cell]));
  const seen = new Set<string>();
  const commits = new Commits();
  const updatedAt = new Date().toISOString();
  for (const change of changes) {
    const row = integer(change.row, "row");
    const col = integer(change.col, "col");
    checkAddress(row, col, sheet);
    const address = `${row}:${col}`;
    if (seen.has(address)) throw new ShownError("A batch can't change the same cell twice.");
    seen.add(address);
    const existing = byAddress.get(address);
    const value = change.value === undefined ? existing?.value ?? null : change.value === null ? null : encodeEmoji(change.value);
    if (value != null && value !== "") checkRules(rules, row, col, String(value));
    if (change.value === undefined && change.style === undefined) continue;
    const style = change.style === undefined ? existing?.style ?? null : change.style === null ? null : JSON.stringify(checkStyle({ ...change.style }));
    if ((value == null || value === "") && style == null) {
      if (existing) commits.delete(tables.cells, { id: Number(existing.id) });
    } else if (existing) {
      commits.update(tables.cells, {
        updated_at: updatedAt, ...(change.value !== undefined ? { value } : {}), ...(change.style !== undefined ? { style } : {}),
      }, { id: Number(existing.id) });
    } else commits.insert(tables.cells, { sheet_id: sheetId, row, col, value, style, updated_at: updatedAt });
  }
  await commits.send(api);
}

// Inserts `count` rows or columns at `at`, or deletes them from there: cells and sizes past it move, and formulas in the
// workbook follow.
async function shift(api: PluginClient, sheetId: number, axis: "row" | "col", at: number, count: number, deleting: boolean) {
  const sheet = await sheetRow(api, sheetId);
  const extent = axis === "row" ? "rows" : "cols";
  integer(at, "at");
  integer(count, "count", 1);
  const limit = sheet[extent] == null ? null : Number(sheet[extent]);
  if (limit !== null && (deleting ? at >= limit || at + count > limit : at > limit)) throw new ShownError(`That ${axis} is outside the sheet's size limit.`);
  if (!deleting && limit !== null && limit + count > maxCoordinate) throw new ShownError(`The ${extent} limit is ${maxCoordinate}.`);
  const sheets = await api.read(tables.sheets, { channel_id: Number(sheet.channel_id) });
  const cellsOf = new Map(await Promise.all(sheets.map(async (s) => [Number(s.id), await api.read(tables.cells, { sheet_id: Number(s.id) })] as const)));
  const cells = cellsOf.get(sheetId) ?? [];
  if (!deleting && cells.some((cell) => Number(cell[axis]) + count > maxCoordinate)) throw new ShownError(`Inserting there would exceed the ${axis} coordinate limit.`);

  const commits = new Commits();
  const names = new Map(sheets.map((s) => [String(s.name).toLowerCase(), Number(s.id)]));
  const gone = (cell: Row) => deleting && Number(cell[axis]) >= at && Number(cell[axis]) < at + count;
  const formulas = new Map<number, string>();
  for (const [id, list] of cellsOf)
    for (const cell of list) {
      if (!String(cell.value ?? "").startsWith("=") || (id === sheetId && gone(cell))) continue;
      const value = shiftReferences(String(cell.value), id, sheetId, names, axis, at, count, deleting);
      if (value !== cell.value) formulas.set(Number(cell.id), value);
    }
  for (const cell of cells) {
    const index = Number(cell[axis]);
    if (gone(cell)) {
      commits.delete(tables.cells, { id: Number(cell.id) });
      continue;
    }
    const moved = deleting ? (index >= at + count ? index - count : index) : (index >= at ? index + count : index);
    const formula = formulas.get(Number(cell.id));
    formulas.delete(Number(cell.id));
    if (moved !== index || formula !== undefined)
      commits.update(tables.cells, { ...(moved !== index ? { [axis]: moved } : {}), ...(formula !== undefined ? { value: formula } : {}) }, { id: Number(cell.id) });
  }
  for (const [id, value] of formulas) commits.update(tables.cells, { value }, { id });

  for (const rule of await api.read(tables.rules, { sheet_id: sheetId })) {
    const range = shiftReferences(`=${String(rule.range)}`, sheetId, sheetId, names, axis, at, count, deleting).slice(1);
    if (range.includes("#REF!")) commits.delete(tables.rules, { id: Number(rule.id) });
    else if (range !== rule.range) commits.update(tables.rules, { range }, { id: Number(rule.id) });
  }

  const sizesKey = axis === "row" ? "row_heights" : "col_widths";
  const sizes = JSON.parse(String(sheet[sizesKey] ?? "{}")) as Record<string, number>;
  const shifted: Record<string, number> = {};
  for (const [indexText, size] of Object.entries(sizes)) {
    const index = Number(indexText);
    if (deleting && index >= at && index < at + count) continue;
    shifted[String(deleting ? (index >= at + count ? index - count : index) : (index >= at ? index + count : index))] = size;
  }
  const settings: Row = {};
  if (Object.keys(sizes).length) settings[sizesKey] = JSON.stringify(shifted);
  if (limit !== null) settings[extent] = Math.max(1, limit + (deleting ? -count : count));
  if (Object.keys(settings).length) commits.update(tables.sheets, settings, { id: sheetId });
  await commits.send(api);
}

export const insertRows = (api: PluginClient, sheetId: number, at: number, count = 1) => shift(api, sheetId, "row", at, count, false);
export const deleteRows = (api: PluginClient, sheetId: number, at: number, count = 1) => shift(api, sheetId, "row", at, count, true);
export const insertCols = (api: PluginClient, sheetId: number, at: number) => shift(api, sheetId, "col", at, 1, false);
export const deleteCols = (api: PluginClient, sheetId: number, at: number, count = 1) => shift(api, sheetId, "col", at, count, true);

// Deletes a row or column, and gives what puts it back: its cells, size and field types, and the formulas that used it.
// What others changed meanwhile stays.
export async function deleteWithUndo(api: PluginClient, sheetId: number, axis: "row" | "col", at: number): Promise<() => Promise<void>> {
  const sheet = await sheetRow(api, sheetId);
  const sizesKey = axis === "row" ? "row_heights" : "col_widths";
  const size = (JSON.parse(String(sheet[sizesKey] ?? "{}")) as Record<string, number>)[at];
  const sheets = await api.read(tables.sheets, { channel_id: Number(sheet.channel_id) });
  const names = new Map(sheets.map((s) => [String(s.name).toLowerCase(), Number(s.id)]));
  // A formula or range as deleting and inserting again leaves it.
  const returned = (formula: string, id: number) => shiftReferences(
    shiftReferences(formula, id, sheetId, names, axis, at, 1, true), id, sheetId, names, axis, at, 1, false);
  const gone: Row[] = [];
  const changed: { id: number; before: string; after: string }[] = [];
  for (const { id } of sheets) for (const cell of await api.read(tables.cells, { sheet_id: Number(id) })) {
    if (Number(id) === sheetId && Number(cell[axis]) === at) gone.push(cell);
    else {
      const before = String(cell.value ?? "");
      const after = returned(before, Number(id));
      if (after !== before) changed.push({ id: Number(cell.id), before, after });
    }
  }
  const rules = (await api.read(tables.rules, { sheet_id: sheetId }))
    .map((rule) => ({ rule, after: returned(`=${String(rule.range)}`, sheetId).slice(1) })).filter(({ rule, after }) => after !== rule.range);
  await shift(api, sheetId, axis, at, 1, true);
  return async () => {
    await shift(api, sheetId, axis, at, 1, false);
    const commits = new Commits();
    const now = await sheetRow(api, sheetId);
    if (size !== undefined)
      commits.update(tables.sheets, { [sizesKey]: JSON.stringify({ ...JSON.parse(String(now[sizesKey] ?? "{}")) as object, [at]: size }) }, { id: sheetId });
    for (const { row, col, value, style, updated_at } of gone) commits.insert(tables.cells, { sheet_id: sheetId, row, col, value, style, updated_at });
    const values = new Map<number, unknown>();
    for (const { id } of sheets) for (const cell of await api.read(tables.cells, { sheet_id: Number(id) })) values.set(Number(cell.id), cell.value);
    for (const { id, before, after } of changed) if (values.get(id) === after) commits.update(tables.cells, { value: before }, { id });
    const ranges = new Map((await api.read(tables.rules, { sheet_id: sheetId })).map((rule) => [Number(rule.id), rule.range]));
    for (const { rule: { id, range, kind, config }, after } of rules) {
      if (after.includes("#REF!")) commits.insert(tables.rules, { sheet_id: sheetId, range, kind, config });
      else if (ranges.get(Number(id)) === after) commits.update(tables.rules, { range }, { id: Number(id) });
    }
    await commits.send(api);
  };
}

function ruleConfig(kind: SheetRule["kind"], config: Record<string, unknown>): string {
  if (!isObject(config)) throw new ShownError("config must be a JSON object.");
  const out = { ...config };
  if (kind === "dropdown" && (!Array.isArray(out.options) || out.options.length === 0)) throw new ShownError("A dropdown needs at least one option.");
  if (kind === "number") {
    for (const key of ["min", "max"])
      if (out[key] !== undefined && !Number.isFinite(Number(out[key]))) throw new ShownError(`${key} must be a number.`);
    if (out.min !== undefined && out.max !== undefined && Number(out.min) > Number(out.max)) throw new ShownError("The minimum can't exceed the maximum.");
  }
  if (kind === "conditional") {
    if (typeof out.condition !== "string" || !/^(>=|<=|<>|=|>|<)\s*[-+]?\d+(?:\.\d+)?$/.test(out.condition))
      throw new ShownError("A conditional rule needs a comparison such as >=10.");
    if (out.style !== undefined) {
      if (!isObject(out.style)) throw new ShownError("style must be a JSON object.");
      checkStyle(out.style);
    }
  }
  return JSON.stringify(out);
}

// Adds or changes a validation or conditional formatting rule; a range has at most one.
export async function setRule(api: PluginClient, sheetId: number, range: string, kind: SheetRule["kind"], config: Record<string, unknown>, ruleId?: number): Promise<{ id: number }> {
  const sheet = await sheetRow(api, sheetId);
  const bounds = rangeBounds(range);
  if (!["dropdown", "number", "date", "checkbox", "conditional"].includes(kind)) throw new ShownError("Unknown rule kind.");
  const text = ruleConfig(kind, config);
  checkAddress(bounds.bottom, bounds.right, sheet);
  if (ruleId !== undefined) {
    const [existing] = await api.read(tables.rules, { id: ruleId, sheet_id: sheetId });
    if (!existing) throw new ShownError("That rule no longer exists.");
    await api.update(tables.rules, { range: bounds.value, kind, config: text }, { id: ruleId });
    return { id: ruleId };
  }
  const [existing] = await api.read(tables.rules, { sheet_id: sheetId, range: bounds.value });
  if (existing) {
    await api.update(tables.rules, { kind, config: text }, { id: Number(existing.id) });
    return { id: Number(existing.id) };
  }
  return { id: await api.insert(tables.rules, { sheet_id: sheetId, range: bounds.value, kind, config: text }) };
}

export async function deleteRule(api: PluginClient, ruleId: number): Promise<void> {
  await api.delete(tables.rules, { id: ruleId });
}
