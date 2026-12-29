import { describe, expect, it } from "vitest";
import { exportWorkbook, importWorkbook } from "../../../../src/plugins/builtin/sheets/transfer";
import type { WorkbookSheet } from "../../../../src/plugins/builtin/sheets/data";

const sheet = (id: number, name: string, cells: { row: number; col: number; value: string }[]) =>
  ({ id, name, cells }) as unknown as WorkbookSheet;
const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

describe("workbook files", () => {
  it("imports what it exported, calendars with their far apart days too", async () => {
    const budget = [{ row: 0, col: 0, value: "Item" }, { row: 1, col: 0, value: "Ads" }];
    const calendar = [{ row: 0, col: 0, value: "Launch" }, { row: 62_436, col: 0, value: "Party" }];
    const file = await bytes(exportWorkbook([sheet(1, "Budget", budget), sheet(2, "Calendar", calendar)], "xlsx", 1));
    const imported = importWorkbook(file, "budget.xlsx", ["Budget"]);
    expect(imported.map((s) => s.name)).toEqual(["Budget (2)", "Calendar"]);
    expect(imported[0].cells).toEqual(budget);
    expect(imported[1].cells).toEqual(calendar);
  });

  it("exports formulas with their results", async () => {
    const cells = [{ row: 0, col: 0, value: "2" }, { row: 0, col: 1, value: "=A1*3" }];
    for (const format of ["xlsx", "ods"] as const) {
      const imported = importWorkbook(await bytes(exportWorkbook([sheet(1, "Sum", cells)], format, 1)), `sum.${format}`, []);
      expect(imported[0].cells, format).toEqual(cells);
    }
    const [old] = importWorkbook(await bytes(exportWorkbook([sheet(1, "Sum", cells)], "xls", 1)), "sum.xls", []);
    expect(old.cells[1].value).toBe("6");
    expect(await exportWorkbook([sheet(1, "Sum", cells)], "csv", 1).text()).toBe("2,6");
  });

  it("keeps formulas on the sheets they came with, and text as text", async () => {
    const budget = [{ row: 0, col: 0, value: "300" }];
    const cells = [{ row: 0, col: 0, value: "=Budget!A1*2" }, { row: 1, col: 0, value: "'00123" }, { row: 2, col: 0, value: "'=no" },
      { row: 3, col: 0, value: "2026-01-02" }, { row: 4, col: 0, value: "TRUE" }, { row: 5, col: 0, value: "'12345678901234567890" }];
    for (const format of ["xlsx", "ods"] as const) {
      const file = await bytes(exportWorkbook([sheet(1, "Budget", budget), sheet(2, "Sum", cells)], format, 1));
      const [first, second] = importWorkbook(file, `a.${format}`, ["Budget"]);
      expect(first.cells, format).toEqual(budget);
      expect(second.cells, format).toEqual([{ row: 0, col: 0, value: "='Budget (2)'!A1*2" }, ...cells.slice(1)]);
    }
  });

  it("keeps every digit of long numbers", async () => {
    const file = await bytes(exportWorkbook([sheet(1, "Ids", [{ row: 0, col: 0, value: "12345678901234567890" }])], "xlsx", 1));
    expect(importWorkbook(file, "a.xlsx", [])[0].cells[0].value).toBe("'12345678901234567890");
  });

  it("refuses more filled cells than the limit", async () => {
    const cells = Array.from({ length: 50_001 }, (_, row) => ({ row, col: 0, value: "x" }));
    const file = await bytes(exportWorkbook([sheet(1, "Big", cells)], "csv", 1));
    expect(() => importWorkbook(file, "big.csv", [])).toThrow("50,000 cells");
  });
});
