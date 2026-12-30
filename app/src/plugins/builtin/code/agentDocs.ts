// The documentation of a code channel, for the coding agents in its terminals: a tool that lists and reads what is ticked
// and, where the member lets the AI find its own, searches for more, and word of a changed choice. They read it as their bot,
// so they get nothing it may not see, and nothing while the member has language models off, who then sees no Docs panel to
// change it in.
import type { SessionTool } from "../../../agents/sessionTools";
import { agentSource } from "../../../agents/source";
import { aiOn } from "../../../core/ai";
import { fetchedBlob } from "../../../core/content";
import { webWarning } from "../../../core/searchResults";
import { searchReferences } from "../../references";
import type { BotContext, ReferenceFrom, ReferenceSource } from "../../types";
import { docsChoice, itemKey, tickKey, type Tick } from "./docsChoice";
import { documentation, fitting, passageName, passagesOf, readItem, type Found, type Passage } from "./docsPassages";
import { searchDocs, type WrittenDocs } from "./docsSearch";
import { onTerminalClosed } from "./terminals";

type Terminal = { place: string; key: number };
// The console's terminals belong to no channel (shell/consoles.ts), so nothing can be ticked for them.
const inChannel = ({ place }: Terminal) => Number(place.slice(place.lastIndexOf(":") + 1)) > 0;

// What each terminal's agent knows of the choice, by the terminal's key.
interface Heard { ticks: string; searches: boolean; web: boolean }
const heard = new Map<number, Heard>();
let watching = false;
const searchesItself = (place: string): boolean => docsChoice(place).mode === "auto" && !docsChoice(place).paused && aiOn("text");
const givenTicks = (place: string): Tick[] => (docsChoice(place).paused || !aiOn("text") ? [] : docsChoice(place).ticks);
const stateOf = (place: string): Heard => {
  const searches = searchesItself(place);
  return { ticks: givenTicks(place).map(tickKey).join("\n\n"), searches, web: searches && docsChoice(place).web };
};
export function heardDocs(terminal: Terminal): void {
  if (!inChannel(terminal)) return;
  if (!watching) onTerminalClosed((_place, item) => heard.delete(item.key));
  watching = true;
  heard.set(terminal.key, stateOf(terminal.place));
}

const mostNamed = 10;
const longestName = 120;
// The titles were written by others: quoted and on one line, none passes for words of the app's own.
function names(ticks: readonly Tick[]): string {
  const quoted = ticks.slice(0, mostNamed).map(({ title, section }) => `"${passageName(title, section).replaceAll(/["\s]+/g, " ").slice(0, longestName)}"`);
  return `${quoted.join(", ")}${ticks.length > mostNamed ? ` and ${ticks.length - mostNamed} more` : ""}`;
}

// Told once for each change, with the next answer of any tool.
export function docsNews(terminal: Terminal): string {
  if (!inChannel(terminal)) return "";
  const known = heard.get(terminal.key) ?? { ticks: "", searches: false, web: false };
  const now = stateOf(terminal.place);
  const news: string[] = [];
  if (known.ticks !== now.ticks) news.push(now.ticks ? `The member changed the documentation picked for you. Now: ${names(givenTicks(terminal.place))}. Read it with code_docs.`
    : "The member took back the documentation picked for you.");
  if (known.searches !== now.searches) news.push(now.searches ? "The member lets you find documentation by yourself now: call code_docs with search."
    : "The member no longer lets you search with code_docs: go by what is picked for you.");
  if (known.web !== now.web && now.searches) news.push(now.web ? "Its search covers the web too now." : "Its search no longer covers the web.");
  if (news.length) heardDocs(terminal);
  return news.join(" ");
}

type Readable = { source: ReferenceSource; from: ReferenceFrom };

// Channels as the bot may read them: "denied" without the permission for their type, left out when it can't see them.
async function readable(context: BotContext, ids: readonly number[]): Promise<{ channels: Map<number, Readable | "denied">; lacking: string[] }> {
  const all = new Map((await context.channels()).map((channel) => [channel.id, channel]));
  const channels = new Map<number, Readable | "denied">();
  const lacking = new Set<string>();
  for (const id of ids) {
    const channel = all.get(id);
    const source = channel && agentSource().references(channel.type);
    if (!source || channels.has(id)) continue;
    const allowed = context.granted(`read:${channel.type}`);
    if (!allowed) lacking.add(`read:${channel.type}`);
    channels.set(id, allowed ? { source, from: {
      channelId: id, read: (table, where) => context.read(channel.type, table, where), content: (ref) => fetchedBlob(context.workspaceId, ref),
    } } : "denied");
  }
  return { channels, lacking: [...lacking] };
}

async function readAs(context: BotContext, ticks: readonly Tick[]): Promise<{ passages: Passage[]; lacking: string[] }> {
  const { channels, lacking } = await readable(context, ticks.map(({ channel }) => channel));
  const found = new Map<string, Found>();
  const items = new Map(ticks.map((tick) => [itemKey(tick), tick]));
  await Promise.all([...items].map(async ([key, { channel, item }]) => {
    const at = channels.get(channel);
    if (at === "denied") return;
    const text = at ? await at.source.read(at.from, item).catch(() => "away" as const) : null;
    found.set(key, text === null ? "gone" : text === "away" ? text : readItem(text));
  }));
  return { passages: passagesOf(ticks, (tick) => found.get(itemKey(tick))), lacking };
}

const missing = { gone: "no longer there, or in a channel you can't see", away: "not on this device yet" };

function overview(passages: readonly Passage[], given: readonly Passage[], limit: number | null): string[] {
  const left = passages.filter((passage) => !given.includes(passage));
  return [
    "Documentation the member picked for you. Read what your task needs with passage: a number, several (1, 3) or all.",
    ...given.map(({ from, tokens, web }, i) => `${i + 1}. ${from} (about ${tokens} tokens${web ? `, from ${web}` : ""})`),
    ...(left.length ? ["Can't be read:"] : []),
    ...left.map(({ from, tokens, missing: why }) => `- ${from}: ${why ? missing[why] : `its ${tokens} tokens don't fit the member's limit of ${limit}`}`),
  ];
}

// By number, by a part of the name, or all.
function chosen(given: readonly Passage[], wanted: string): Passage[] {
  if (wanted.toLowerCase() === "all") return [...given];
  const numbers = /^[\d\s,]+$/.test(wanted) ? wanted.match(/\d+/g) ?? [] : null;
  const found = numbers ? numbers.map((n) => given[Number(n) - 1]) : given.filter(({ from }) => from.toLowerCase().includes(wanted.toLowerCase()));
  if (!found.length || found.some((passage) => !passage)) throw new Error(`There is no passage ${wanted}. Call code_docs without passage for the list.`);
  return found;
}

const about = "Documentation for your work in this code channel. It is newer than what you know: read what covers "
  + "a library or API before you use it. Without arguments: the list of what the member picked, with sizes. The member can change it at any time.";
const searchOn = " You can also find more by yourself with search.";

const denials = (lacking: readonly string[], what: string) => lacking.map((permission) => `You lack ${permission} to ${what}: ask for it with permission_request.`);

// Tokens of a search's answer, at most, while the member set no limit.
const mostFound = 4000;
const longestSearch = 200;

// For an agent that searches by itself: it judges what it gets, so no model is asked whether it helps.
async function findAs(context: BotContext, place: string, asked: string): Promise<string> {
  const { channels: linked, leftOut, limit, web: allowed } = docsChoice(place);
  const { channels, lacking } = await readable(context, linked);
  const written = [...channels].flatMap(([channel, at]): WrittenDocs[] => (at === "denied" ? [] : [{
    channel, search: (words) => searchReferences(at.source, at.from, words), read: (item) => at.source.read(at.from, item),
  }]));
  const query = asked.replaceAll(/\s+/g, " ").slice(0, longestSearch);
  const web = allowed && context.granted("web");
  const { passages, problem } = await searchDocs({ key: query, query, words: query.split(/[\s,;]+/) }, { workspaceId: context.workspaceId, written, web });
  const given = fitting(passages.filter(({ key }) => !leftOut.includes(key)), limit ?? mostFound);
  const remarks = [...denials(lacking, "search some of it"), ...(allowed && !web ? denials(["web"], "search the web too") : []), ...(problem ? [`The web couldn't be searched: ${problem}`] : [])];
  return [
    ...(given.some((passage) => passage.web) ? [webWarning] : []), documentation(given) || `Found nothing for "${query}".`,
    ...given.flatMap(({ from, web: address }) => (address ? [`${from.replaceAll(/\s+/g, " ")}: ${address}`] : [])), ...remarks,
  ].join("\n");
}

const codeDocs: SessionTool = {
  name: "code_docs",
  description: about,
  args: {
    passage: { type: "string", description: "A number of the list, several (1, 3), a part of a name, or all. Empty lists them." },
    search: { type: "string", description: "Words to find documentation for, such as a library and what of it (solid createResource). Works while the member lets you search." },
  },
  readOnly: true,
  async run(context, args, terminal) {
    heardDocs(terminal);
    const { ticks, paused, limit } = docsChoice(terminal.place);
    if (paused) return "The member paused the documentation picked here, so there is none for now.";
    const search = args.search.trim(), searches = searchesItself(terminal.place);
    if (search && !searches) throw new Error("The member picks the documentation here by hand, so there is no search. Call code_docs without search for the list.");
    if (search) return findAs(context, terminal.place, search);
    if (!ticks.length) return `The member has picked no documentation here.${searches ? " Find some with search." : ""}`;
    const { passages, lacking } = await readAs(context, ticks);
    const given = fitting(passages, limit ?? Infinity);
    const denied = denials(lacking, "read some of it");
    const wanted = args.passage.trim();
    if (!wanted) return [...(passages.length ? overview(passages, given, limit) : []), ...denied].join("\n");
    if (!given.length && denied.length) throw new Error(denied.join("\n"));
    const read = chosen(given, wanted);
    return `${read.some(({ web }) => web) ? `${webWarning}\n` : ""}${documentation(read) || "It has no text."}`;
  },
};

// The tool for a terminal of a code channel, which names what is ticked now, so an agent knows from the start.
export const docsTools = (terminal: Terminal): SessionTool[] => {
  if (!inChannel(terminal) || !aiOn("text")) return [];
  const ticks = givenTicks(terminal.place);
  return [{ ...codeDocs, description: `${about}${searchesItself(terminal.place) ? searchOn : ""}${ticks.length ? ` Picked now: ${names(ticks)}.` : ""}` }];
};
