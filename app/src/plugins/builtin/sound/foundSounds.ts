// Sounds found on Freesound: which results to show, and one as a file for the library.
import { createSignal } from "solid-js";
import { isNonCommercial, type Credit } from "../../../core/credits";
import { readJson, writeJson } from "../../../core/storage";
import type { SoundResult, searchSounds } from "../../../core/userServer";

export type Search = (query: string, page: number, commercial?: boolean) => ReturnType<typeof searchSounds>;

const commercialKey = "mw.sound.search.commercial";
const [commercialOnly, setCommercial] = createSignal(readJson(commercialKey, false));
export { commercialOnly };
export function setCommercialOnly(on: boolean): void {
  setCommercial(on);
  writeJson(commercialKey, on);
}

// Authors whose sounds are left out of every search on this device.
const hiddenKey = "mw.sound.search.hiddenAuthors";
const [hiddenAuthors, setHidden] = createSignal<string[]>(readJson(hiddenKey, []));
export { hiddenAuthors };
export function hideAuthor(name: string, hide: boolean): void {
  setHidden((all) => [...all.filter((n) => n !== name), ...(hide ? [name] : [])]);
  writeJson(hiddenKey, hiddenAuthors());
}

// "" for a result without one.
export const previewOf = (sound: SoundResult) => {
  const url = sound.previews["preview-hq-mp3"] ?? "";
  return /^https:\/\/([\w-]+\.)*freesound\.org\//i.test(url) ? url : "";
};

export const isWanted = (sound: SoundResult, commercial = commercialOnly()) => !!previewOf(sound)
  && !hiddenAuthors().includes(sound.username) && !(commercial && isNonCommercial(sound.license));

// Pages can hold little or nothing that is wanted, so a search reads on until it has a few, within the server's limit.
const enough = 6;
const mostPages = 4;

export async function findSounds(search: Search, query: string, from: number, commercial = commercialOnly()) {
  const results: SoundResult[] = [];
  let page = from;
  for (; ; page++) {
    const found = await search(query, page, commercial);
    results.push(...found.results.filter((sound) => isWanted(sound, commercial)));
    if (!found.more || results.length >= enough || page - from + 1 >= mostPages) return { results, page, more: found.more };
  }
}

export async function soundFile(sound: SoundResult): Promise<{ file: File; credits: Credit[] }> {
  const url = previewOf(sound);
  if (!url) throw new Error("That result has no Freesound preview.");
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not download the preview.");
  return {
    file: new File([await response.blob()], sound.name.replace(/\.[a-z0-9]+$/i, "") + ".mp3", { type: "audio/mpeg" }),
    credits: [{ author: sound.username, license: sound.license, source: sound.url }],
  };
}
