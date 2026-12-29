// Sheets, cells and rules through the plugin's plain writes.
import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { sheets } from "../../../../src/system/sheets";
import {
  addSheet, deleteCols, deleteRows, deleteSheet, deleteWithUndo, insertCols, insertRows, renameSheet, setCells, setRule, setSheet, type CellStyle,
} from "../../../../src/plugins/builtin/sheets/data";

function setup() {
  const backend = new MockBackend();
  backend.load(sheets);
  return new ApiClient(new MockTransport(backend)).plugin("sheets");
}

const cellsOf = async (api: ReturnType<typeof setup>) => (await api.read("sheets_cells")).map((c) => [c.row, c.col, c.value]);

describe("sheets data", () => {
  it("batches cell edits and shifts cells when rows or columns are inserted and deleted", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Sheet 1");
    await setCells(api, id, [{ row: 0, col: 0, value: "top" }, { row: 1, col: 1, value: "middle" }, { row: 3, col: 2, value: "bottom" }]);
    await insertRows(api, id, 1);
    await insertCols(api, id, 1);
    expect(await cellsOf(api)).toEqual([[0, 0, "top"], [2, 2, "middle"], [4, 3, "bottom"]]);
    await deleteRows(api, id, 1, 2);
    await deleteCols(api, id, 1, 1);
    expect(await cellsOf(api)).toEqual([[0, 0, "top"], [2, 2, "bottom"]]);
  });

  it("lets formulas follow a renamed sheet", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Budget");
    const { id: other } = await addSheet(api, 1, "Other");
    await setCells(api, other, [{ row: 0, col: 0, value: "=budget!A1+MyBudget!A1" }, { row: 1, col: 0, value: '="Budget!A1"&\'Budget\'!B2' }]);
    await renameSheet(api, id, "Bob's plan");
    expect(await cellsOf(api)).toEqual([[0, 0, "='Bob''s plan'!A1+MyBudget!A1"], [1, 0, "=\"Budget!A1\"&'Bob''s plan'!B2"]]);
    await renameSheet(api, id, "Plan");
    await expect(renameSheet(api, other, "PLAN")).rejects.toThrow("already exists");
    expect((await cellsOf(api))[0]).toEqual([0, 0, "=Plan!A1+MyBudget!A1"]);
    await setSheet(api, other, { locked: true });
    await expect(renameSheet(api, id, "Budget")).rejects.toThrow("Other is locked");
  });

  it("moves field types with their cells, and puts a deleted row back with all that used it", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Sheet 1");
    const { id: other } = await addSheet(api, 1, "Other");
    await setCells(api, id, [{ row: 1, col: 0, value: "2" }, { row: 2, col: 0, value: "3" }, { row: 5, col: 0, value: "=SUM(A2:A3)+A2" }]);
    await setCells(api, other, [{ row: 0, col: 0, value: "='Sheet 1'!A2" }]);
    await setRule(api, id, "A2:A3", "number", {});
    await setRule(api, id, "B2:B2", "checkbox", {});
    await insertRows(api, id, 0);
    const ranges = async () => (await api.read("sheets_rules")).map((rule) => rule.range).sort();
    expect(await ranges()).toEqual(["A3:A4", "B3:B3"]);
    await setCells(api, other, [{ row: 0, col: 2, value: "='Sheet 1'!A3" }, { row: 0, col: 3, value: "='Sheet 1'!A3" }]);
    const putBackKeepingChanges = await deleteWithUndo(api, id, "row", 2);
    await setCells(api, other, [{ row: 0, col: 2, value: "='Sheet 1'!A1" }, { row: 0, col: 3, value: null }]);
    await putBackKeepingChanges();
    expect((await cellsOf(api)).filter(([row, col]) => row === 0 && Number(col) >= 2)).toEqual([[0, 2, "='Sheet 1'!A1"]]);
    const before = await cellsOf(api);
    const putBack = await deleteWithUndo(api, id, "row", 2);
    expect(await ranges()).toEqual(["A3:A3"]);
    await putBack();
    expect((await cellsOf(api)).sort()).toEqual(before.sort());
    expect(await ranges()).toEqual(["A3:A4", "B3:B3"]);
  });

  it("validates ranges, limits, and batch addresses", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Sheet 1");
    await setSheet(api, id, { rows: 2, cols: 3 });
    await expect(setCells(api, id, [{ row: 2, col: 0, value: "outside" }])).rejects.toThrow(/outside this sheet/);
    await expect(setCells(api, id, [{ row: 0, col: 0, value: "a" }, { row: 0, col: 0, value: "b" }])).rejects.toThrow(/same cell twice/);
  });

  it("accepts a style object in conditional formatting rules", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Conditional");
    await setRule(api, id, "A1:B2", "conditional", { condition: ">=10", style: { background: "#336699", color: "#ffffff" } });
    const [rule] = await api.read("sheets_rules", { sheet_id: id });
    expect(JSON.parse(String(rule.config))).toEqual({ condition: ">=10", style: { background: "#336699", color: "#ffffff" } });
    await expect(setRule(api, id, "A0:B2", "dropdown", {})).rejects.toThrow(/range must look like/);
  });

  it("refuses an insert that would shift cells past the coordinate limit", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Sheet 1");
    await setSheet(api, id, { rows: null });
    await setCells(api, id, [{ row: 1_000_000, col: 0, value: "edge" }]);
    await expect(insertRows(api, id, 0)).rejects.toThrow(/coordinate limit/);
  });

  it("validates calendar settings", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Calendar");
    const [created] = await api.read("sheets_sheets", { id });
    expect([created.rows, created.cols, created.calendar]).toEqual([1000, 26, JSON.stringify({ itemsPerDay: 4 })]);
    await setSheet(api, id, { calendar: { month: "2024-02", firstWeekday: 1, itemsPerDay: 4 } });
    await expect(setSheet(api, id, { calendar: { firstWeekday: 7 } })).rejects.toThrow(/firstWeekday/);
  });

  it("stores sheet locks and validates currency styles", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Locked");
    await setSheet(api, id, { locked: true });
    expect((await api.read("sheets_sheets", { id }))[0].locked).toBe(true);
    await setCells(api, id, [{ row: 0, col: 0, value: "1234.5", style: { format: "currency", currency: "EUR", align: "center", verticalAlign: "bottom", strike: true } }]);
    expect(JSON.parse(String((await api.read("sheets_cells", { sheet_id: id }))[0].style))).toMatchObject({
      currency: "EUR", align: "center", verticalAlign: "bottom", strike: true,
    });
    await expect(setCells(api, id, [{ row: 0, col: 0, style: { format: "currency", currency: "ZZZ" } }])).rejects.toThrow(/supported currency code/);
  });

  it("persists and validates row heights and column widths", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Resizable");
    await setSheet(api, id, { col_widths: { 0: 240, 3: 96 }, row_heights: { 1: 48 } });
    await insertRows(api, id, 1);
    await insertCols(api, id, 1);
    const [sheet] = await api.read("sheets_sheets", { id });
    expect(JSON.parse(String(sheet.col_widths))).toEqual({ 0: 240, 4: 96 });
    expect(JSON.parse(String(sheet.row_heights))).toEqual({ 2: 48 });
    await expect(setSheet(api, id, { col_widths: { 0: 40 } })).rejects.toThrow(/between 48 and 600/);
    await expect(setSheet(api, id, { row_heights: { 0: 201 } })).rejects.toThrow(/between 20 and 200/);
    await expect(setCells(api, id, [{ row: 0, col: 0, style: { verticalAlign: "baseline" } as unknown as CellStyle }])).rejects.toThrow(/verticalAlign/);
  });

  it("appends rows and columns at the configured table bounds", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Table");
    await insertRows(api, id, 1000);
    await insertCols(api, id, 26);
    const [sheet] = await api.read("sheets_sheets", { id });
    expect([sheet.rows, sheet.cols]).toEqual([1001, 27]);
  });

  it("remaps calendar item rows by date when cells per day changes and protects occupied slots", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Calendar");
    await setSheet(api, id, { mode: "calendar", calendar: { itemsPerDay: 4 } });
    await setCells(api, id, [{ row: 20_000 * 4, col: 0, value: "first" }, { row: 20_000 * 4 + 2, col: 0, value: "third" }]);
    await expect(setSheet(api, id, { calendar: { itemsPerDay: 2 } })).rejects.toThrow(/extra daily slots/);
    await setCells(api, id, [{ row: 20_000 * 4 + 2, col: 0, value: null }]);
    await setSheet(api, id, { calendar: { itemsPerDay: 2 } });
    expect((await api.read("sheets_cells", { sheet_id: id })).map((cell) => [cell.row, cell.value])).toEqual([[20_000 * 2, "first"]]);
    await setSheet(api, id, { mode: "grid" });
    await setSheet(api, id, { mode: "calendar" });
  });

  it("keeps one sheet and removes its rows when deleting another", async () => {
    const api = setup();
    const first = await addSheet(api, 1, "First");
    await expect(deleteSheet(api, first.id)).rejects.toThrow(/keep at least one sheet/);
    const second = await addSheet(api, 1, "Second");
    await setCells(api, second.id, [{ row: 0, col: 0, value: "x" }]);
    await setRule(api, second.id, "A1:B2", "dropdown", { options: ["x"] });
    await deleteSheet(api, second.id);
    expect(await api.read("sheets_sheets")).toHaveLength(1);
    expect(await api.read("sheets_cells")).toEqual([]);
    expect(await api.read("sheets_rules")).toEqual([]);
  });

  it("enforces dropdown, number, and checkbox rules when cells change", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Sheet 1");
    await setRule(api, id, "A1", "dropdown", { options: ["red", "blue"] });
    await expect(setCells(api, id, [{ row: 0, col: 0, value: "green" }])).rejects.toThrow(/dropdown options/);
    await setCells(api, id, [{ row: 0, col: 0, value: "blue" }]);
    await setRule(api, id, "B1", "number", { min: 0, max: 10 });
    await expect(setCells(api, id, [{ row: 0, col: 1, value: "11" }])).rejects.toThrow(/number rule/);
    await setRule(api, id, "C1", "checkbox", {});
    await expect(setCells(api, id, [{ row: 0, col: 2, value: "perhaps" }])).rejects.toThrow(/checkbox value/);
  });

  it("shifts formulas and turns deleted references into #REF!", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Sheet 1");
    await setCells(api, id, [{ row: 0, col: 0, value: "10" }, { row: 1, col: 0, value: "20" }, { row: 0, col: 1, value: "=SUM(A2:A3)+$A$2" }]);
    await insertRows(api, id, 1);
    let [formula] = await api.read("sheets_cells", { row: 0, col: 1 });
    expect(formula.value).toBe("=SUM(A3:A4)+$A$3");
    await deleteRows(api, id, 2, 1);
    [formula] = await api.read("sheets_cells", { row: 0, col: 1 });
    expect(formula.value).toBe("=SUM(A3:A3)+#REF!");
  });

  it("moves more cells than one commit holds", async () => {
    const api = setup();
    const { id } = await addSheet(api, 1, "Big");
    await setSheet(api, id, { rows: null });
    for (let start = 0; start < 1500; start += 500)
      await setCells(api, id, Array.from({ length: 500 }, (_, i) => ({ row: start + i, col: 0, value: String(start + i) })));
    await insertRows(api, id, 0);
    const rows = (await api.read("sheets_cells", { sheet_id: id })).map((c) => Number(c.row));
    expect(Math.min(...rows)).toBe(1);
    expect(rows).toHaveLength(1500);
  });
});
