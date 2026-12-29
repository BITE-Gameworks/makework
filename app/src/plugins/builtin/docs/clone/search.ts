// Searching a cloned site: its own search needs its server, so the app looks through the titles and the markdown.
import type { SitePage } from "./archive";
import { plain } from "../../../../markdown/plain";

export interface SiteHit {
  page: SitePage;
  // The text around the first place it was found.
  excerpt: string;
}

const around = 60;
const longest = 160;


function excerptAt(text: string, at: number): string {
  const start = Math.max(0, text.lastIndexOf(" ", Math.max(0, at - around)));
  const part = plain(text.slice(start, start + longest * 2)).slice(0, longest);
  return `${start > 0 ? "..." : ""}${part}`;
}

// Pages that have every word, best first: in the title, then in a heading, then by how often.
export function searchPages(pages: readonly SitePage[], texts: ReadonlyMap<string, string>, query: string, most = 50): SiteHit[] {
  const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
  if (!words.length) return [];
  const whole = query.trim().toLowerCase();
  const found: { hit: SiteHit; score: number }[] = [];
  for (const page of pages) {
    if (!page.file) continue;
    const text = texts.get(page.file) ?? "";
    const low = text.toLowerCase();
    const title = page.title.toLowerCase();
    if (!words.every((word) => title.includes(word) || low.includes(word))) continue;
    let score = title === whole ? 1000 : title.includes(whole) ? 400 : 0;
    for (const word of words) {
      if (title.includes(word)) score += 100;
      score += Math.min(20, low.split(word).length - 1);
    }
    if (low.split("\n").some((line) => line.startsWith("#") && line.includes(whole))) score += 60;
    const exact = low.indexOf(whole);
    const at = exact >= 0 ? exact : Math.max(0, ...words.map((word) => low.indexOf(word)).filter((i) => i >= 0).slice(0, 1));
    found.push({ hit: { page, excerpt: excerptAt(text, at) }, score });
  }
  return found.sort((a, b) => b.score - a.score).slice(0, most).map((f) => f.hit);
}
