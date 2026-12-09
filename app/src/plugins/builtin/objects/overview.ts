import { counted, tally } from "../../overviewKit";
import type { OverviewProvider } from "../../types";
import { decodeEmoji } from "../../../markdown/emoji";
import { tables } from "./model";

const describe = (n: number) => {
  const { value, label } = counted(n, "object");
  return `${value} ${label}`;
};

const textOf = (value: unknown) => {
  try { return decodeEmoji(String(JSON.parse(String(value)))); }
  catch { return ""; }
};

export const objectsOverview: OverviewProvider = async (context) => {
  const types = (await context.rows(tables.types)).sort((a, b) => Number(a.z) - Number(b.z) || a.id - b.id);
  const objects = await context.rows(tables.objects);
  const values = await context.rows(tables.values);
  const names = new Map(objects.map((o) => [o.id, decodeEmoji(String(o.name))]));
  const counts = new Map<number, number>();
  for (const o of objects) counts.set(Number(o.type_id), (counts.get(Number(o.type_id)) ?? 0) + 1);
  return {
    content: [{
      title: "Types",
      items: types.map((t) => ({ title: decodeEmoji(String(t.name)), detail: describe(counts.get(t.id) ?? 0), icon: "channel-objects" })),
    }],
    stats: [counted(objects.length, "object"), counted(types.length, "type")],
    members: tally(objects.map((o) => o.author_id)),
    contribution: "object",
    texts: values.filter((v) => String(v.value ?? "").startsWith('"')).map((v) => ({
      text: textOf(v.value),
      in: () => ({ title: names.get(Number(v.object_id)) ?? "", icon: "channel-objects", target: { kind: "object", id: Number(v.object_id) } }),
    })),
  };
};
