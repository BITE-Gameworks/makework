// Markdown as the words a reader sees: without its marks, addresses and pictures. What stands in `code` stays as it is,
// so `<Suspense>` keeps its name.
const withoutMarks = (text: string) => text
  .replaceAll(/<\/?[a-z][^>\n]*>|&\w+;/gi, " ").replaceAll(/[`*|]+|^#+\s|^>\s/gm, "");

export const plain = (text: string) => text
  .replaceAll(/!\[[^\]\n]*\]\([^)\n]*\)?/g, "").replaceAll(/\[([^\]\n]*)\]\([^)\n]*\)?/g, "$1")
  .split(/(`[^`\n]+`)/).map((part, i) => (i % 2 ? part.slice(1, -1) : withoutMarks(part))).join("")
  .replaceAll(/\s+/g, " ").trim();
