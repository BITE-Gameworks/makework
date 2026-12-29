import { describe, expect, it } from "vitest";
import { cellsText, followCut, movedFormula, pastedCells, textCells } from "../../../../src/plugins/builtin/sheets/cellClip";

const at = (row: number, col: number) => ({ top: row, bottom: row, left: col, right: col });

describe("Cells on the clipboard", () => {
  it("keeps rows, and cells with tabs, lines and quotes, through text", () => {
    const cells = [["10", "a\tb"], ["two\nlines", 'say "hi"'], ["", "end"]];
    expect(textCells(cellsText(cells))).toEqual(cells);
    expect(cellsText([["1"], ["2"], ["3"]])).toBe("1\n2\n3");
    expect(textCells('5" pipe\tx\r\n6\ty\r\n')).toEqual([['5" pipe', "x"], ["6", "y"]]);
  });

  it("moves references that aren't fixed with $", () => {
    expect(movedFormula("=A1+$A1+A$1+$A$1", 2, 1)).toBe("=B3+$A3+B$1+$A$1");
    expect(movedFormula("=SUM(A1:B2)&\"A1\"&'Q A1'!A1&Plan!Z9", 1, 1)).toBe("=SUM(B2:C3)&\"A1\"&'Q A1'!B2&Plan!AA10");
    expect(movedFormula("=LOG10(A2)", -1, 0)).toBe("=LOG10(A1)");
    expect(movedFormula("=A1", -1, 0)).toBe("=#REF!");
    expect(movedFormula("A1", 1, 1)).toBe("A1");
  });

  it("lets references to cells that were cut along follow, and no others", () => {
    const area = { top: 1, bottom: 2, left: 1, right: 3 };
    expect(movedFormula("=B2-C2", 19, 1, area)).toBe("=C21-D21");
    expect(movedFormula("=SUM($B$2:C3)+SUM(B2:B9)+A1+Plan!B2", 1, 0, area)).toBe("=SUM($B$3:C4)+SUM(B2:B9)+A1+Plan!B2");
  });

  it("lets formulas elsewhere follow cells that were cut", () => {
    const clip = { id: "a", sheet: 1, row: 0, col: 0, cut: true, cells: [[{ value: "2", style: null }]] };
    const cells = [{ row: 0, col: 1, value: "=A1*3+A2" }, { row: 5, col: 5, value: "=A2" }, { row: 0, col: 3, value: "=A1" }];
    expect(followCut(cells, clip, { row: 0, col: 3 })).toEqual([{ row: 0, col: 1, value: "=D1*3+A2" }]);
  });

  it("fills the selection with what fits it several times, and keeps formulas of cut cells", () => {
    const cell = { value: "=A1", style: { bold: true } };
    const from = { row: 0, col: 1, cut: false };
    expect(pastedCells([[cell]], { top: 0, bottom: 1, left: 1, right: 2 }, from).map((change) => change.value)).toEqual(["=A1", "=B1", "=A2", "=B2"]);
    expect(pastedCells([[cell]], at(5, 5), { ...from, cut: true })).toEqual([{ row: 5, col: 5, value: "=A1", style: { bold: true } }]);
    expect(pastedCells([["1", "2"], ["3", "4"]], at(1, 1)).map((change) => [change.row, change.col, change.value]))
      .toEqual([[1, 1, "1"], [1, 2, "2"], [2, 1, "3"], [2, 2, "4"]]);
  });
});
