// The documentation of a code channel as models get it, ticked or found (docsSearch.ts): the passages there are now, how
// long each is, and those that fit.
import { textTokens } from "../../../core/llm";
import { findSection, sectionPath, sectionsOf, type Section } from "../../../markdown/sections";
import type { ReferenceText } from "../../types";
import { itemKey, tickKey, type Tick } from "./docsChoice";

export interface ReadItem extends ReferenceText { sections(): Section[] }
// An item as it was read last. "gone": its channel has it no more. "away": it can't be read now.
export type Found = ReadItem | "gone" | "away";

export function readItem(text: ReferenceText): ReadItem {
  let sections: Section[] | undefined;
  return { ...text, sections: () => (sections ??= sectionsOf(text.text)) };
}

export interface Passage {
  // Tells it apart from the others, and stays the same while its text changes.
  key: string;
  // Missing for one the AI found itself.
  tick?: Tick;
  // Where one that was found in a channel is.
  at?: Omit<Tick, "title">;
  // "React: useState > Reference"
  from: string;
  text: string;
  tokens: number;
  // The address of a text saved from the web.
  web?: string;
  // Why there is no text.
  missing?: "gone" | "away";
}

export const tokensOf = (text: string): number => Math.ceil(textTokens(text));

export const passageName = (title: string, section: string | null): string => (section === null ? title : `${title} > ${sectionPath(section)}`);

function passageOf(tick: Tick, item: Found): Passage {
  const none = (missing: "gone" | "away"): Passage => ({ key: tickKey(tick), tick, from: passageName(tick.title, tick.section), text: "", tokens: 0, missing });
  if (typeof item === "string") return none(item);
  const text = tick.section === null ? item.text.trim() : findSection(item.sections(), tick.section)?.text;
  if (text === undefined) return none("gone");
  return { key: tickKey(tick), tick, from: passageName(item.title, tick.section), text, tokens: tokensOf(text), ...(item.web && { web: item.web }) };
}

const keysIn = (sections: readonly Section[]): string[] => sections.flatMap((section) => [section.key, ...keysIn(section.inside)]);

// The items in the order they were ticked, the sections of each in the order of its text. Ones that aren't read yet
// (undefined) are left out.
export function passagesOf(ticks: readonly Tick[], itemOf: (tick: Tick) => Found | undefined): Passage[] {
  const byItem = new Map<string, Tick[]>();
  for (const tick of ticks) byItem.set(itemKey(tick), [...(byItem.get(itemKey(tick)) ?? []), tick]);
  return [...byItem.values()].flatMap((own) => {
    const item = itemOf(own[0]);
    if (item === undefined) return [];
    const order = own.length > 1 && typeof item !== "string" ? keysIn(item.sections()) : [];
    const placeOf = ({ section }: Tick) => (section === null ? -1 : order.indexOf(section));
    return own.sort((a, b) => placeOf(a) - placeOf(b)).map((tick) => passageOf(tick, item));
  });
}

// What is sent within so many tokens: whole passages in their order, without each that no longer fits.
export function fitting(passages: readonly Passage[], limit: number): Passage[] {
  let left = limit;
  return passages.filter(({ tokens, missing }) => {
    if (missing || tokens > left) return false;
    left -= tokens;
    return true;
  });
}

export const totalTokens = (passages: readonly Passage[]): number => passages.reduce((sum, { tokens }) => sum + tokens, 0);

// The text was written by others, so it can't end the frame it is in.
const framed = (text: string) => text.replaceAll(/<(?=\/(?:passage|documentation)\b)/gi, "< ");

// Passages as a model gets them, "" for none.
export function documentation(passages: readonly Passage[]): string {
  const parts = passages.filter(({ text }) => text).map(({ from, text }) => `<passage from="${from.replaceAll(/["\s]+/g, " ")}">\n${framed(text)}\n</passage>\n`);
  return parts.length ? `<documentation>\n${parts.join("")}</documentation>` : "";
}
