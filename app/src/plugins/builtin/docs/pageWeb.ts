// A docs channel's pages as a web (overview/Web.tsx): what each page holds, and which pages belong together.
import type { Row } from "../../../api/types";
import { decodeEmoji } from "../../../markdown/emoji";
import { linksIn, type WebLink } from "../../../overview/links";
import type { Subject } from "../../../overview/Web";
import { counted, tally, writers } from "../../overviewKit";

const heading = /^#{1,6}\s+(.+?)\s*#*$/gm;
const fence = /^(```|~~~)[\s\S]*?^\1/gm;
const firstLines = 3;

// A line as it reads, without its markdown.
const plain = (line: string) => line.replace(/!?\[([^\][]*)\]\([^)]*\)/g, "$1").replace(/^[\s>#*+-]+|[*_~`|]/g, "").replace(/\s+/g, " ").trim();

const lineAt = (text: string, at: number) => {
  const end = text.indexOf("\n", at);
  return text.slice(text.lastIndexOf("\n", at - 1) + 1, end < 0 ? undefined : end);
};

// Pages no other page links to (being a sub-page is not a link).
export function unlinkedPages(subjects: Subject[], links: WebLink[]): Subject[] {
  const linked = new Set(links.filter((l) => !l.relation && l.from !== l.to).map((l) => l.to));
  return subjects.filter((s) => !linked.has(s.id));
}

export function pageWeb(rows: Row[], workspaceId: string, channelId: number): { subjects: Subject[]; links: WebLink[] } {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const title = (row: Row) => decodeEmoji(String(row.title ?? ""));
  const children = new Map<number, number>();
  for (const row of rows) if (row.parent_id !== null) children.set(Number(row.parent_id), (children.get(Number(row.parent_id)) ?? 0) + 1);
  const links: WebLink[] = [];
  const subjects = rows.map((row): Subject => {
    const body = decodeEmoji(String(row.body ?? ""));
    const prose = body.replace(fence, "");
    const headings = [...prose.matchAll(heading)].map((m) => ({ title: plain(m[1]), icon: "text-left" }));
    const lines = prose.split("\n").filter((line) => !line.startsWith("#")).map(plain).filter(Boolean).slice(0, firstLines);
    const parent = row.parent_id === null ? undefined : byId.get(Number(row.parent_id));
    if (parent) links.push({ from: row.id, to: parent.id, relation: "sub-page", in: { title: `Sub-page of ${title(parent)}`, icon: "docs-page" } });
    for (const { ref, at } of linksIn(body))
      if (ref.workspaceId === workspaceId && ref.channelId === channelId && ref.target?.kind === "page")
        links.push({ from: row.id, to: Number(ref.target.id), in: { title: plain(lineAt(body, at)) || title(row), icon: "docs-page" } });
    return {
      id: row.id, changed: Date.parse(String(row.updated_at)) || undefined, name: title(row), icon: "docs-page", subtitle: parent ? `Page in ${title(parent)}` : "Page",
      summary: {
        content: [{ title: "Headings", items: headings }, { title: "Beginning", items: lines.map((line) => ({ title: line, icon: "docs-page" })) }]
          .filter((group) => group.items.length > 0),
        stats: [
          counted(body.match(/\S+/g)?.length ?? 0, "word"), counted(children.get(row.id) ?? 0, "sub-page"), counted([...body.matchAll(/!\[/g)].length, "image"),
          ...(row.updated_at ? [{ value: new Date(String(row.updated_at)), label: "last edit" }] : []),
        ].filter((stat) => stat.value !== 0),
        // Who made it and who edited it last: how much each wrote isn't kept.
        members: tally(writers([row])), contribution: "",
      },
    };
  });
  return { subjects, links };
}
