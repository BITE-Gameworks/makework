// The documentation a code channel gives to its models: the linked channels, what is ticked in them, whether the AI may find
// more by itself and how much may be sent. Kept on this device like the open files. It says what was picked, never what is in it.
import { untrack } from "solid-js";
import { findSection, holds, type Section } from "../../../markdown/sections";
import { createPlaceStore } from "./placeStore";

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
  // "auto": the AI also finds its own (autoDocs.ts).
  mode: "manual" | "auto";
  // Whether it may look on the web for that. Off until the member turns it on.
  web: boolean;
  // Passages it found that aren't to be sent, by their keys, the last one at the end.
  leftOut: string[];
}

const nothing: DocsChoice = { channels: [], ticks: [], limit: null, paused: false, mode: "manual", web: false, leftOut: [] };
const choices = createPlaceStore<DocsChoice>("code.docs.", (stored) => ({ ...nothing, ...stored as Partial<DocsChoice> | undefined }));

export const docsChoice = (place: string): DocsChoice => choices.get(place);
export const changeDocs = (place: string, change: Partial<DocsChoice>): void => choices.set(place, { ...untrack(() => docsChoice(place)), ...change });

export function linkChannel(place: string, id: number, on: boolean): void {
  const { channels, ticks } = untrack(() => docsChoice(place));
  const others = channels.filter((channel) => channel !== id);
  changeDocs(place, on ? { channels: [...others, id] } : { channels: others, ticks: ticks.filter((tick) => tick.channel !== id) });
}

const mostLeftOut = 200;
export function leaveOut(place: string, key: string, out: boolean): void {
  const others = untrack(() => docsChoice(place)).leftOut.filter((left) => left !== key);
  changeDocs(place, { leftOut: out ? [...others, key].slice(-mostLeftOut) : others });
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
