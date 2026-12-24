// Links to the timelines of a channel that has them.
import type { Row } from "../../../api/types";
import type { ClientPlugin } from "../../types";

type LinkSource = NonNullable<ClientPlugin["links"]>[string];

const nameOf = (row: Row) => String(row.name ?? "Timeline");

export const timelineLinks = (table: string): LinkSource => ({
  async resolve(target, { api }) {
    if (target.kind !== "timeline") return null;
    const [row] = await api.read(table, { id: Number(target.id) });
    return row && !row.deleted ? { title: nameOf(row), icon: "columns" } : null;
  },
  async search(query, { api, channel }) {
    return (await api.read(table, { channel_id: channel.id })).filter((r) => !r.deleted && nameOf(r).toLowerCase().includes(query.toLowerCase()))
      .slice(0, 5).map((r) => ({ kind: "timeline", id: r.id, title: nameOf(r), icon: "columns" }));
  },
});
