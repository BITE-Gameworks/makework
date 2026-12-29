// The documentation ticked in a code channel, for the coding agents in its terminals: a tool that lists and reads it, and
// word of a changed choice. They read it as their bot, so they get nothing it may not see, and nothing while the member
// has language models off, who then sees no Docs panel to change it in.
import type { SessionTool } from "../../../agents/sessionTools";
import { agentSource } from "../../../agents/source";
import { aiOn } from "../../../core/ai";
import { fetchedBlob } from "../../../core/content";
import { webWarning } from "../../../core/searchResults";
import type { BotContext, ReferenceFrom } from "../../types";
import { docsChoice, itemKey, tickKey, type Tick } from "./docsChoice";
import { documentation, fitting, passageName, passagesOf, readItem, type Found, type Passage } from "./docsPassages";
import { onTerminalClosed } from "./terminals";

type Terminal = { place: string; key: number };
// The console's terminals belong to no channel (shell/consoles.ts), so nothing can be ticked for them.
const inChannel = ({ place }: Terminal) => Number(place.slice(place.lastIndexOf(":") + 1)) > 0;

// What each terminal's agent knows to be ticked, by the terminal's key.
const heard = new Map<number, string>();
let watching = false;
const givenTicks = (place: string): Tick[] => (docsChoice(place).paused || !aiOn("text") ? [] : docsChoice(place).ticks);
const stateOf = (place: string) => givenTicks(place).map(tickKey).join("\n\n");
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
  if (!inChannel(terminal) || (heard.get(terminal.key) ?? "") === stateOf(terminal.place)) return "";
  heardDocs(terminal);
  const ticks = givenTicks(terminal.place);
  return ticks.length ? `The member changed the documentation picked for you. Now: ${names(ticks)}. Read it with code_docs.`
    : "The member took back the documentation picked for you.";
}

async function readAs(context: BotContext, ticks: readonly Tick[]): Promise<{ passages: Passage[]; lacking: string[] }> {
  const channels = new Map((await context.channels()).map((channel) => [channel.id, channel]));
  const found = new Map<string, Found>();
  const lacking = new Set<string>();
  const items = new Map(ticks.map((tick) => [itemKey(tick), tick]));
  await Promise.all([...items].map(async ([key, { channel: id, item }]) => {
    const channel = channels.get(id);
    const source = channel && agentSource().references(channel.type);
    if (!source) return void found.set(key, "gone");
    if (!context.granted(`read:${channel.type}`)) return void lacking.add(`read:${channel.type}`);
    const from: ReferenceFrom = {
      channelId: id, read: (table, where) => context.read(channel.type, table, where), content: (ref) => fetchedBlob(context.workspaceId, ref),
    };
    const text = await source.read(from, item).catch(() => "away" as const);
    found.set(key, text === null ? "gone" : text === "away" ? text : readItem(text));
  }));
  return { passages: passagesOf(ticks, (tick) => found.get(itemKey(tick))), lacking: [...lacking] };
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

const about = "Documentation the member picked for your work in this code channel. It is newer than what you know: read what covers "
  + "a library or API before you use it. Without passage: the list, with sizes. The member can change it at any time.";

const codeDocs: SessionTool = {
  name: "code_docs",
  description: about,
  args: { passage: { type: "string", description: "A number of the list, several (1, 3), a part of a name, or all. Empty lists them." } },
  readOnly: true,
  async run(context, args, terminal) {
    heardDocs(terminal);
    const { ticks, paused, limit } = docsChoice(terminal.place);
    if (paused) return "The member paused the documentation picked here, so there is none for now.";
    if (!ticks.length) return "The member has picked no documentation here.";
    const { passages, lacking } = await readAs(context, ticks);
    const given = fitting(passages, limit ?? Infinity);
    const denied = lacking.map((permission) => `You lack ${permission} to read some of it: ask for it with permission_request.`);
    const wanted = args.passage.trim();
    if (!wanted) return [...(passages.length ? overview(passages, given, limit) : []), ...denied].join("\n");
    if (!given.length && denied.length) throw new Error(denied.join("\n"));
    const read = chosen(given, wanted);
    return `${read.some(({ web }) => web) ? `${webWarning}\n` : ""}${documentation(read).trimEnd() || "It has no text."}`;
  },
};

// The tool for a terminal of a code channel, which names what is ticked now, so an agent knows from the start.
export const docsTools = (terminal: Terminal): SessionTool[] => {
  if (!inChannel(terminal) || !aiOn("text")) return [];
  const ticks = givenTicks(terminal.place);
  return [{ ...codeDocs, description: ticks.length ? `${about} Picked now: ${names(ticks)}.` : about }];
};
