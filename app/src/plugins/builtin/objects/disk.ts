import type { DiskContext, DiskEntry, DiskLayout } from "../../types";
import type { ApiValue } from "../../../api/types";
import { catalogFrom, exportText, tables } from "./model";

type Rows = Record<string, ApiValue>[];
const safeName = (value: string) => value.replace(/[\\/:*?"<>|]/g, "-").trim() || "Type";

export const objectsDisk: DiskLayout = {
  about: "Each type of object as `Type.json5` (or `.json`, as the channel is set), its objects by key, for a game or tool to read. "
    + "Read only: edits here are not taken back into the channel.",
  entries(context: DiskContext): DiskEntry[] {
    const rows = (table: string) => context.rows("objects", table) as Rows;
    const catalog = catalogFrom({
      settings: rows(tables.settings).sort((a, b) => Number(b.id) - Number(a.id))[0] ?? null,
      types: rows(tables.types), fields: rows(tables.fields), objects: rows(tables.objects),
      values: rows(tables.values), links: rows(tables.links),
    });
    return catalog.types.map((type) => ({
      path: [`${context.name([], `type:${type.id}`, safeName(type.name))}.${catalog.format}`],
      text: exportText(catalog, catalog.format, [type.id]),
    }));
  },
};
