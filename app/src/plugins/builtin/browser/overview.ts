import { counted, live, newest, tally } from "../../overviewKit";
import type { OverviewProvider } from "../../types";

export const browserOverview: OverviewProvider = async (context) => {
  const bookmarks = live(await context.rows("browser_bookmarks")).sort((a, b) => Number(a.z) - Number(b.z));
  const visits = newest(await context.rows("browser_history"), "visited_at");
  const item = (row: (typeof visits)[number], icon: string) => ({ title: String(row.title || row.url), icon, detail: String(row.url) });
  return {
    content: [
      { title: "Open now", items: (await context.rows("browser_pages")).map((p) => item(p, "channel-browser")) },
      { title: "Bookmarks", items: bookmarks.map((b) => item(b, "star")) },
      { title: "Recently visited", items: visits.slice(0, 20).map((v) => item(v, "history")) },
    ],
    stats: [counted(visits.length, "recent visit"), counted(bookmarks.length, "bookmark")],
    members: tally([...visits, ...bookmarks].map((row) => row.author_id)),
    contribution: "visit",
    texts: bookmarks.map((b) => ({ text: String(b.url), in: () => item(b, "star") })),
  };
};
