// The documentation a code channel gives to its models: the linked channels, what is ticked in them and how much may be
// sent. Kept on this device like the open files. It says what was picked, never what is in it.
import { createSignal, untrack, type Signal } from "solid-js";
import { readJson, writeJson } from "../../../core/storage";
import { findSection, holds, type Section } from "../../../markdown/sections";

// A ticked item of a linked channel (ReferenceItem): all of it, or one section (markdown/sections.ts).
export interface Tick {
  channel: number;
  item: string;
  section: string | null;
  // The item's title when it was ticked, for when it is gone.
  title: string;
}

export interface DocsChoice {
  channels: number[];
  // In the order they were ticked, which they are sent in: what comes later never changes what is before it.
  ticks: Tick[];
  // Tokens to send at most, null for as many as the model has room for.
  limit: number | null;
  paused: boolean;
}

const nothing: DocsChoice = { channels: [], ticks: [], limit: null, paused: false };
const prefix = "code.docs.";
const stored = (place: string): DocsChoice => ({ ...nothing, ...readJson<Partial<DocsChoice>>(prefix + place, nothing) });

const choices = new Map<string, Signal<DocsChoice>>();
function signalOf(place: string): Signal<DocsChoice> {
  let signal = choices.get(place);
  if (!signal) choices.set(place, (signal = createSignal(stored(place))));
  return signal;
}

// A channel can also be shown in a window of its own, where it can be changed too.
if (typeof window !== "undefined") window.addEventListener("storage", ({ key }) => {
  const place = key?.startsWith(prefix) ? key.slice(prefix.length) : "";
  if (choices.has(place)) signalOf(place)[1](stored(place));
});

// `place`: "workspace:channel", as in terminals.
export const docsChoice = (place: string): DocsChoice => signalOf(place)[0]();
export function changeDocs(place: string, change: Partial<DocsChoice>): void {
  const [choice, setChoice] = signalOf(place);
  const next = { ...untrack(choice), ...change };
  setChoice(next);
  writeJson(prefix + place, next);
}

export function linkChannel(place: string, id: number, on: boolean): void {
  const { channels, ticks } = untrack(() => docsChoice(place));
  const others = channels.filter((channel) => channel !== id);
  changeDocs(place, on ? { channels: [...others, id] } : { channels: others, ticks: ticks.filter((tick) => tick.channel !== id) });
}

export const itemKey = ({ channel, item }: Pick<Tick, "channel" | "item">): string => `${channel}/${item}`;
export const tickKey = (tick: Tick): string => `${itemKey(tick)}\n${tick.section ?? "\t"}`;

export type Mark = "on" | "some" | "off";

// The box of an item, or of one of its sections. `own`: the item's ticks. `inside`: the sections right in it, as far as they are known.
export function markOf(own: readonly Tick[], section: string | null, inside: readonly Section[]): Mark {
  if (own.some((tick) => holds(tick.section, section))) return "on";
  if (inside.length && inside.every((part) => markOf(own, part.key, part.inside) === "on")) return "on";
  return own.some((tick) => holds(section, tick.section)) ? "some" : "off";
}

const insideOf = (sections: readonly Section[], key: string | null) => (key === null ? sections : findSection(sections, key)?.inside ?? []);

// All of `sections` without the one `key` names, as few as say it.
const without = (sections: readonly Section[], key: string): string[] =>
  sections.flatMap((section) => (section.key === key ? [] : holds(section.key, key) ? without(section.inside, key) : [section.key]));

// The ticks after a press on the box of `at`. `sections`: all of its item's.
export function pressed(ticks: readonly Tick[], at: Tick, sections: readonly Section[]): Tick[] {
  const isOwn = (tick: Tick) => itemKey(tick) === itemKey(at);
  const kept = ticks.filter((tick) => !(isOwn(tick) && holds(at.section, tick.section)));
  if (markOf(ticks.filter(isOwn), at.section, insideOf(sections, at.section)) !== "on") return [...kept, at];
  // A bigger tick it was in makes way for the rest of what that held.
  return kept.flatMap((tick) => (isOwn(tick) && holds(tick.section, at.section)
    ? without(insideOf(sections, tick.section), at.section!).map((section) => ({ ...tick, section })) : [tick]));
}
