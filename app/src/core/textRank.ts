// How well texts fit some words, for finding documentation without a search server: a word that few of the texts have
// counts more, and so does one in a title. Names in code count by their parts too. No app state, so plugin packages use
// it too.
import { trimChars } from "./text";

// A text's part of the ranking: for each word whether its title has it, and how often its text does.
export interface WordCounts { titled: boolean[]; times: number[] }

const inWord = /[\p{L}\p{N}_]/u;
// More of the same word says little more about what a text covers.
const mostTimes = 20;

const isCapital = (letter: string | undefined) => !!letter && letter !== letter.toLowerCase();
const isSmall = (letter: string | undefined) => !!letter && letter !== letter.toUpperCase();
// A capital that begins a part of a name: the S in "useState" and the B in "HTMLButton".
const isHump = (text: string, at: number) => isCapital(text[at]) && (!isCapital(text[at - 1]) || isSmall(text[at + 1]));

// Where a word begins like this one, in a name too: "route" finds "router", "button" finds "Fl_Button" and "isButton",
// and "use" doesn't find "because". `low`: the text in lower case.
function timesIn(text: string, low: string, word: string, most: number): number {
  // Few letters are longer in lower case; then places in the two don't match.
  const humps = text.length === low.length;
  let times = 0;
  for (let at = low.indexOf(word); at >= 0 && times < most; at = low.indexOf(word, at + word.length)) {
    const before = low[at - 1];
    if (at === 0 || !inWord.test(word[0]) || !inWord.test(before) || before === "_" || (humps && isHump(text, at))) times++;
  }
  return times;
}

// Without the s of a plural, which finds both. Not "this", "class" or "status".
const singular = (word: string) => (word.length > 3 && /[^isu]s$/.test(word) ? word.slice(0, -1) : word);

export const rankWords = (words: readonly string[]): string[] => [...new Set(words.map((word) => singular(word.toLowerCase())).filter(Boolean))];

// `words`: from rankWords.
export function countWords(words: readonly string[], title: string, text: string): WordCounts {
  const lowTitle = title.toLowerCase(), lowText = text.toLowerCase();
  return { titled: words.map((word) => timesIn(title, lowTitle, word, 1) > 0), times: words.map((word) => timesIn(text, lowText, word, mostTimes)) };
}

const titleWeight = 1.5;

// The score of each text among the others, 0 for one with none of the words.
function wordScores(counts: readonly WordCounts[]): number[] {
  const words = counts[0]?.times.length ?? 0;
  const weights = Array.from({ length: words }, (_, w) => {
    const having = counts.filter(({ titled, times }) => titled[w] || times[w]).length;
    return Math.log(1 + counts.length / (having + 1)) + 0.1;
  });
  return counts.map(({ titled, times }) => weights.reduce((sum, weight, w) =>
    sum + weight * ((titled[w] ? titleWeight : 0) + times[w] / (times[w] + 1.5)), 0));
}

// Those with any of the words, best first, at most so many. `counts`: of each item, in the same order.
export function bestFirst<T>(items: readonly T[], counts: readonly WordCounts[], most: number): T[] {
  const scores = wordScores(counts);
  return items.map((item, i) => ({ item, score: scores[i] })).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score).slice(0, most).map(({ item }) => item);
}

// A name or word as an index keeps it, and its parts, the same way: "Fl_Buttons" is "fl_button", of "fl" and "button".
// A plain word is its own only part. Null for a single letter, which says nothing.
export interface NameWords { whole: string; parts: string[] }

// Not the end of a number, as in 0xFF.
export const namePattern = /(?<!\p{N})[\p{L}_$][\p{L}\p{M}\p{N}_$]*/gu;
const partPattern = /\p{Lu}+(?!\p{Ll})|\p{Lu}?[\p{Ll}\p{Lo}\p{Lm}\p{M}]+/gu;

const vowel = /[aeiouy]/;

// One word for its forms: "load" for "loads", "loading" and "loader", "resiz" for "resize" and "resizable", "query" for
// "queries". It needn't be a word, only the same for all of them.
function wordOf(text: string): string {
  let word = text.toLowerCase();
  if (word.length < 4) return word;
  if (word.length > 4 && /ies?$/.test(word)) return word.replace(/ies?$/, "y");
  word = /(?:x|ss|sh|[^a]ch)es$/.test(word) ? word.slice(0, -2) : singular(word);
  const stem = /^(.{3,})(?:able|ible|ing|ed)$/.exec(word)?.[1] ?? /^(.{4,})er$/.exec(word)?.[1];
  if (stem && vowel.test(stem)) word = stem.replace(/([bdfgmnprt])\1$/, "$1");
  return word.length > 3 && word.endsWith("e") ? word.slice(0, -1) : word;
}

// The parts as they are written.
export const nameParts = (name: string): string[] => (name.match(partPattern) ?? []).filter((part) => part.length > 1);

export function nameWords(name: string): NameWords | null {
  const whole = trimChars(name, "_$");
  if (whole.length < 2) return null;
  const parts = [...new Set(nameParts(whole).map(wordOf))];
  return { whole: wordOf(whole), parts: parts.length ? parts : [wordOf(whole)] };
}
