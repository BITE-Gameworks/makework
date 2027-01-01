// Sounds found on Freesound: their MP3 previews, which are what the library gets.
import type { Credit } from "../../../core/credits";
import type { SoundResult } from "../../../core/userServer";

const isPreview = (url: string) => /^https:\/\/([\w-]+\.)*freesound\.org\//i.test(url);

// "" for a result without one.
export const previewOf = (r: SoundResult) => {
  const url = r.previews["preview-hq-mp3"] ?? "";
  return isPreview(url) ? url : "";
};

export const foundCredit = (r: SoundResult): Credit => ({ author: r.username, license: r.license, source: r.url });

export async function downloadFound(r: SoundResult): Promise<File> {
  const url = previewOf(r);
  if (!url) throw new Error("That result has no Freesound preview.");
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not download the preview.");
  return new File([await response.blob()], `${r.name.replace(/\.[a-z0-9]+$/i, "")}.mp3`, { type: "audio/mpeg" });
}
