// Find in files' matching, shared by the main process (a code channel's run folder, codeTools.js) and the page (the
// open file's newest text, and every file in the web app), so a hit is the same wherever it was found. No imports,
// so both can load it.

// Files larger than this, in bytes, are not searched.
export const searchLimit = 1024 * 1024;
// The most hits one search returns.
export const maxHits = 500;
// Characters of the line shown before and after a hit.
const before = 30;
const after = 60;

// Where `needle` (lower case) is in `text`, ignoring case: at most `room` hits, each with its offset, its line (from 1)
// and the text around it on that line.
export function findIn(text, needle, room = maxHits) {
  const hits = [];
  if (!needle) return hits;
  const lower = text.toLowerCase();
  let line = 1;
  let lineStart = 0;
  for (let at = lower.indexOf(needle); at >= 0 && hits.length < room; at = lower.indexOf(needle, at + needle.length)) {
    for (let next = text.indexOf("\n", lineStart); next >= 0 && next < at; next = text.indexOf("\n", lineStart)) {
      line++;
      lineStart = next + 1;
    }
    const end = text.indexOf("\n", at);
    const lineText = text.slice(lineStart, end < 0 ? undefined : end);
    const column = at - lineStart;
    hits.push({
      offset: at, length: needle.length, line,
      before: lineText.slice(Math.max(0, column - before), column),
      match: lineText.slice(column, column + needle.length),
      after: lineText.slice(column + needle.length, column + needle.length + after),
    });
  }
  return hits;
}
