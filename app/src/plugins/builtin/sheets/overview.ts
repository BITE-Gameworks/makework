import { counted, tally } from "../../overviewKit";
import type { OverviewProvider } from "../../types";
import { cellAddress } from "./formula";

export const sheetsOverview: OverviewProvider = async (context) => {
  const sheets = (await context.rows("sheets_sheets")).sort((a, b) => Number(a.z) - Number(b.z) || a.id - b.id);
  const cells = (await context.rows("sheets_cells", { column: "sheet_id", ids: sheets.map((s) => s.id) })).filter((c) => c.value);
  const names = new Map(sheets.map((s) => [s.id, String(s.name)]));
  return {
    content: [{ title: "Sheets", items: sheets.map((s) => ({ title: String(s.name), icon: "channel-table" })) }],
    stats: [
      counted(cells.length, "filled cell"), counted(cells.filter((c) => String(c.value).startsWith("=")).length, "formula"), counted(sheets.length, "sheet"),
    ],
    members: tally(cells.map((c) => c.author_id)),
    contribution: "cell",
    texts: cells.map((c) => ({
      text: String(c.value), in: () => ({ title: `${names.get(Number(c.sheet_id))}!${cellAddress(Number(c.row), Number(c.col))}`, icon: "channel-table", target: { kind: "cell", id: c.id } }),
    })),
  };
};
