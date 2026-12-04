import { decodeEmoji } from "../../../markdown/emoji";
import { counted, live, newest, tally, writers } from "../../overviewKit";
import type { OverviewProvider } from "../../types";

export const docsOverview: OverviewProvider = async (context) => {
  const pages = newest(live(await context.rows("docs_pages")), "updated_at");
  const item = (p: (typeof pages)[number]) => ({ title: decodeEmoji(String(p.title ?? "")), icon: "docs-page", target: { kind: "page", id: p.id } });
  const words = pages.reduce((sum, p) => sum + (String(p.body ?? "").match(/\S+/g)?.length ?? 0), 0);
  return {
    content: [{ title: "Pages", items: pages.map(item) }],
    stats: [
      counted(pages.length, "page"), counted(words, "word"),
      ...(pages[0]?.updated_at ? [{ value: new Date(String(pages[0].updated_at)), label: "last edit" }] : []),
    ],
    members: tally(writers(pages)),
    contribution: "page",
    texts: pages.map((p) => ({ text: String(p.body ?? ""), in: () => item(p) })),
  };
};
