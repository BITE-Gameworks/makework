import { counted, live, newest, tally } from "../../overviewKit";
import type { OverviewProvider } from "../../types";
import { snippet } from "./data";

export const chatOverview: OverviewProvider = async (context) => {
  const all = live(await context.rows("chat_messages"));
  const messages = newest(all.filter((m) => m.kind === "message" || m.kind === "poll"));
  const byId = new Map(messages.map((m) => [m.id, m]));
  const [attachments, pins] = await Promise.all([
    context.rows("chat_attachments", { column: "message_id", ids: byId.keys() }),
    context.rows("chat_pins"),
  ]);
  const item = (m: (typeof messages)[number], icon: string) => ({
    title: snippet(String(m.body ?? "")), icon, detail: context.users.get(Number(m.author_id)).displayName, target: { kind: "message", id: m.id },
  });
  return {
    content: [
      { title: "Pinned", items: newest(pins).flatMap((p) => byId.get(Number(p.message_id)) ?? []).map((m) => item(m, "pin")) },
      { title: "Polls", items: messages.filter((m) => m.kind === "poll").map((m) => item(m, "poll")) },
      { title: "Files", items: attachments.sort((a, b) => b.id - a.id).map((a) => ({
        title: String(a.name), icon: String(a.mime).startsWith("image/") ? "image" : "file", target: { kind: "message", id: Number(a.message_id) },
      })) },
      { title: "Latest messages", items: messages.slice(0, 20).map((m) => item(m, "comment")) },
    ],
    stats: [
      counted(messages.length, "message"),
      counted(new Set(messages.map((m) => m.thread_id).filter(Boolean)).size, "thread"),
      counted(attachments.length, "file"),
      ...(messages[0] ? [{ value: new Date(String(messages[0].created_at)), label: "last message" }] : []),
    ],
    members: tally(messages.map((m) => m.author_id)),
    contribution: "message",
    texts: messages.map((m) => ({ text: String(m.body ?? ""), in: () => item(m, m.kind === "poll" ? "poll" : "comment") })),
  };
};
