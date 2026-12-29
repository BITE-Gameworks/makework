import { describe, expect, it } from "vitest";
import { FormulaBook, FormulaError } from "../../../../src/plugins/builtin/sheets/formula";

const sheet = { id: 1, name: "Main" };
const cells = (values: [number, number, string][]) => values.map(([row, col, value]) => ({ sheetId: 1, row, col, value }));

describe("Sheets formulas", () => {
  it("evaluates arithmetic, operators, ranges, and common functions", () => {
    const book = new FormulaBook([sheet], cells([
      [0, 0, "2"], [1, 0, "3"], [2, 0, "=SUM(A1:A2)"],
      [0, 1, "=IF(A3=5,ROUND(2.345,2),0)"], [1, 1, "=A1&\" apples\""], [2, 1, "=50%+0.25"],
      [3, 0, "=IF(FALSE,A1,6)"],
    ]));
    expect(book.get(1, 2, 0)).toBe(5);
    expect(book.get(1, 0, 1)).toBe(2.35);
    expect(book.get(1, 1, 1)).toBe("2 apples");
    expect(book.get(1, 2, 1)).toBe(0.75);
    expect(book.get(1, 3, 0)).toBe(6);
  });

  it("resolves cross-sheet references and lookup functions", () => {
    const book = new FormulaBook(
      [{ id: 1, name: "Main" }, { id: 2, name: "Budget 2" }],
      [
        { sheetId: 1, row: 0, col: 0, value: "='Budget 2'!B1*2" },
        { sheetId: 1, row: 1, col: 0, value: "=VLOOKUP(\"pear\",'Budget 2'!A1:B2,2,FALSE)" },
        { sheetId: 1, row: 2, col: 0, value: "=INDEX('Budget 2'!A1:B2,2,2)" },
        { sheetId: 1, row: 3, col: 0, value: "=XLOOKUP(\"apple\",'Budget 2'!A1:A2,'Budget 2'!B1:B2)" },
        { sheetId: 2, row: 0, col: 0, value: "pear" },
        { sheetId: 2, row: 0, col: 1, value: "4" },
        { sheetId: 2, row: 1, col: 0, value: "apple" },
        { sheetId: 2, row: 1, col: 1, value: "8" },
      ],
    );
    expect(book.get(1, 0, 0)).toBe(8);
    expect(book.get(1, 1, 0)).toBe(4);
    expect(book.get(1, 2, 0)).toBe(8);
    expect(book.get(1, 3, 0)).toBe(8);
  });

  it("reports cycles, missing names and division by zero", () => {
    const book = new FormulaBook([sheet], cells([
      [0, 0, "=B1"], [0, 1, "=A1"], [0, 2, "=1/0"], [0, 3, "=UNKNOWN(1)"], [0, 4, "=IFERROR(C1,7)"],
    ]));
    expect(String(book.get(1, 0, 0))).toBe("#CYCLE!");
    expect(String(book.get(1, 0, 2))).toBe("#DIV/0!");
    expect(String(book.get(1, 0, 3))).toBe("#NAME?");
    expect(book.get(1, 0, 4)).toBe(7);
  });

  const value = (formula: string, others: [number, number, string][] = []) => new FormulaBook([sheet], cells([[9, 9, formula], ...others])).get(1, 9, 9);

  it("counts empty cells as 0 and keeps text marked with '", () => {
    expect(value("=A1+A2")).toBe(0);
    expect(value("=A1*2")).toBe(0);
    expect(value('=IF(A1=0,"zero","no")')).toBe("zero");
    expect(value('=IF(A1="","empty","no")')).toBe("empty");
    expect(value("='")).toBeInstanceOf(FormulaError);
    expect(value("'=A1")).toBe("=A1");
    expect(value("=A1+1", [[0, 0, "text"]])).toEqual(new FormulaError("#VALUE!"));
  });

  it("calculates with dates", () => {
    const day: [number, number, string][] = [[0, 0, "2026-12-28"], [0, 1, "2027-01-02"]];
    expect(value("=B1-A1", day)).toBe(5);
    expect((value("=A1+4", day) as Date).toISOString().slice(0, 10)).toBe("2027-01-01");
    expect(value("=A1=DATE(2026,12,28)", day)).toBe(true);
  });

  it("looks up in sorted tables, ignoring case", () => {
    const table: [number, number, string][] = [[0, 0, "0"], [0, 1, "low"], [1, 0, "50"], [1, 1, "mid"], [2, 0, "90"], [2, 1, "high"]];
    expect(value("=VLOOKUP(70,A1:B3,2,TRUE)", table)).toBe("mid");
    expect(value("=VLOOKUP(5,A1:B2,2,TRUE)", [[0, 0, "5"], [0, 1, "first"], [1, 0, "5"], [1, 1, "last"]])).toBe("last");
    expect(value("=VLOOKUP(70,A1:B3,2,FALSE)", table)).toEqual(new FormulaError("#N/A"));
    expect(value('=VLOOKUP("PEAR",A1:B1,2,FALSE)', [[0, 0, "pear"], [0, 1, "4"]])).toBe(4);
  });

  it("rounds halves away from zero and has the common functions", () => {
    expect(value("=ROUND(1.005,2)")).toBe(1.01);
    expect(value("=ROUND(-2.5,0)")).toBe(-3);
    expect(value("=ROUNDUP(2.1,0)")).toBe(3);
    expect(value("=MOD(-1,3)")).toBe(2);
    expect(value('=RIGHT("abc",0)')).toBe("");
    expect(value('=SUBSTITUTE("abc","b","$&")')).toBe("a$&c");
    const rows: [number, number, string][] = [[0, 0, "a"], [0, 1, "1"], [1, 0, "b"], [1, 1, "2"], [2, 0, "a"], [2, 1, "5"]];
    expect(value('=SUMIFS(B1:B3,A1:A3,"a",B1:B3,">1")', rows)).toBe(5);
    expect(value('=AVERAGEIF(A1:A3,"a",B1:B3)', rows)).toBe(3);
    expect(value("=MEDIAN(B1:B3)", rows)).toBe(2);
  });
});
