import { parseLink, type LinkRef } from "../core/linkText";
import { plural } from "../core/plural";
import type { LinkTarget, OverviewItem, OverviewText } from "../plugins/types";

const linkPattern = /(?:makework:\/\/|https:\/\/app\.makework\.dev\/open\/)[^\s"'<>()[\]\\`|]+/g;

// Every MakeWork link written in a text.
export function linksIn(text: string): { url: string; ref: LinkRef; at: number }[] {
  return [...text.matchAll(linkPattern)].flatMap((match) => {
    // The end of a sentence or of emphasis isn't part of the link.
    for (const url of [match[0], match[0].replace(/[.,;:!?*_~]{1,8}$/, "")]) {
      const ref = parseLink(url);
      if (ref) return [{ url, ref, at: match.index }];
    }
    return [];
  });
}

// One reason two things in a web are joined.
export interface WebLink {
  from: number;
  to: number;
  // What in `from` it is written in.
  in?: OverviewItem;
  // The object in `to` it points at, and the link itself to look its name up.
  target?: LinkTarget;
  url?: string;
  // Joined by how they are arranged instead of a written link: what `from` is to `to` ("sub-page").
  relation?: string;
}

// The links in a channel's texts to other channels of its workspace.
export function channelLinks(texts: Iterable<OverviewText>, workspaceId: string, channelId: number): WebLink[] {
  const found: WebLink[] = [];
  for (const { text, in: source } of texts) {
    const links = linksIn(text).filter(({ ref }) => ref.workspaceId === workspaceId && ref.channelId !== channelId);
    if (links.length === 0) continue;
    const item = source?.();
    for (const { url, ref } of links) found.push({ from: channelId, to: ref.channelId, in: item, target: ref.target, url });
  }
  return found;
}

// Two things joined by links, either way.
export interface Edge {
  a: number;
  b: number;
  links: WebLink[];
}

// One edge per pair; links to what isn't listed (deleted, or not visible to the member) are left out.
export function edgesOf(ids: Iterable<number>, links: Iterable<WebLink>): Edge[] {
  const known = new Set(ids);
  const edges = new Map<string, Edge>();
  for (const link of links) {
    if (link.from === link.to || !known.has(link.from) || !known.has(link.to)) continue;
    const a = Math.min(link.from, link.to), b = Math.max(link.from, link.to);
    const edge = edges.get(`${a}:${b}`);
    if (edge) edge.links.push(link);
    else edges.set(`${a}:${b}`, { a, b, links: [link] });
  }
  return [...edges.values()];
}

// What members call the objects whose kind is named otherwise in links.
const nouns: Record<string, string> = { node: "layer", party: "watch event" };

// Why two things are joined, in a few words: the one thing all links are about by name, else how many of what
// ("2 tasks, 1 page"). `nameOf` names an object, when it is known.
export function reason(edge: Edge, nameOf: (to: number, target: LinkTarget) => string | undefined): string {
  const parts = [...new Set(edge.links.flatMap((l) => l.relation ?? []))];
  const links = edge.links.filter((l) => !l.relation);
  const targets = new Map(links.map((l) => [l.target ? `${l.to}/${l.target.kind}/${l.target.id}` : String(l.to), l]));
  const [only] = targets.values();
  const name = targets.size !== 1 ? undefined : only.target ? nameOf(only.to, only.target) : links.length === 1 ? only.in?.title : undefined;
  if (name) return [...parts, name].join(", ");

  // Objects count once however often they are linked; plain links to the channel or page count each.
  const counts = new Map<string, number>();
  const add = (noun: string) => counts.set(noun, (counts.get(noun) ?? 0) + 1);
  for (const { target } of targets.values()) if (target) add(nouns[target.kind] ?? target.kind);
  for (const link of links) if (!link.target) add("link");
  return [...parts, ...[...counts].sort((x, y) => y[1] - x[1]).map(([noun, n]) => plural(n, noun))].join(", ");
}
