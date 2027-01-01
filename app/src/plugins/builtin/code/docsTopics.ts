// The topics that come up in a code channel, the most used first (docs/ai.md): the more one is used, the more of its
// documentation goes along, and what isn't used any more is forgotten. Kept on this device, as a restart shouldn't undo it.
import { untrack } from "solid-js";
import { createPlaceStore } from "./placeStore";

// `key`: its words as the index has them (docsFocus.ts). `name`: as it was written last. `used`: how often, less for what
// is longer ago.
export interface Topic { key: string; name: string; used: number }

const mostTopics = 32;
// What each use leaves of the others: half after about 23.
const fading = 0.97;
// Less than this is forgotten: used once, and not in the last 45 uses.
const leastUsed = 0.25;

const topics = createPlaceStore<readonly Topic[]>("code.topics.", (stored) => (Array.isArray(stored) ? stored as Topic[] : []));

export const topicsOf = (place: string): readonly Topic[] => topics.get(place);

// Names from code say more than words: "Fl_Button" stays when "button" is written.
const isName = (name: string) => /[\p{Ll}\p{N}]\p{Lu}|_/u.test(name);

// `again`: it was counted for this line already, so at most its name is new.
export type Use = Pick<Topic, "key" | "name"> & { again?: boolean };

export function useTopics(place: string, uses: readonly Use[]): void {
  if (!uses.length) return;
  const known = untrack(() => topicsOf(place));
  const now = uses.map(({ key, name, again }): Topic => {
    const before = known.find((topic) => topic.key === key);
    return { key, name: before && isName(before.name) && !isName(name) ? before.name : name, used: (before?.used ?? 0) + (again && before ? 0 : 1) };
  });
  const left = uses.every(({ again }) => again) ? 1 : fading;
  const others = known.filter(({ key }) => !now.some((topic) => topic.key === key)).map((topic) => ({ ...topic, used: topic.used * left }));
  topics.set(place, [...now, ...others].filter(({ used }) => used >= leastUsed).sort((a, b) => b.used - a.used).slice(0, mostTopics));
}

// One topic, or all. Gives what brings them back.
export function forgetTopics(place: string, key?: string): () => void {
  const before = untrack(() => topicsOf(place));
  topics.set(place, key === undefined ? [] : before.filter((topic) => topic.key !== key));
  return () => topics.set(place, before);
}
