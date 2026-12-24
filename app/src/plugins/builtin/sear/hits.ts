// The words someone searched for, set apart in what was found.

// Too common to say why something was found.
const common = new Set(("a an and are as at be by can do does for from how i in is it my of on or that the this to was what when " +
  "where which who why will with you your").split(" "));

const letter = String.raw`[\p{L}\p{M}\p{N}]`;

// Finds words that begin with one of the query's; short ones only whole. Null when the query has none worth it.
export function wordsOf(query: string): RegExp | null {
  // Operators (site:example.com) aren't words of the text.
  const words = query.toLowerCase().replace(/(^|\s)-?\w+:\S*/g, " ").match(new RegExp(`${letter}+(?:['’]${letter}+)*`, "gu")) ?? [];
  const wanted = [...new Set(words)].filter((word) => !common.has(word))
    .map((word) => (word.length > 3 ? `${word}${letter}*` : `${word}(?!${letter})`));
  return wanted.length ? new RegExp(`((?<!${letter})(?:${wanted.join("|")}))`, "giu") : null;
}

// The text cut at those words: every second piece is one.
export const cutAt = (text: string, words: RegExp | null): string[] => (words ? text.split(words) : [text]);
