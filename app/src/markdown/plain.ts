// Markdown as the words a reader sees: without its marks, addresses and pictures. What stands in `code` stays as it is,
// so `<Suspense>` keeps its name.
const withoutMarks = (text: string) => text
  .replaceAll(/<\/?[a-z][^>\n]*>|&\w+;/gi, " ").replaceAll(/[`*|]+|^#+\s|^>\s/gm, "");

const pictures = /!\[[^\]\n]*\]\([^)\n]*\)?/g;

export const plain = (text: string) => text
  .replaceAll(pictures, "").replaceAll(/\[([^\]\n]*)\]\([^)\n]*\)?/g, "$1")
  .split(/(`[^`\n]+`)/).map((part, i) => (i % 2 ? part.slice(1, -1) : withoutMarks(part))).join("")
  .replaceAll(/\s+/g, " ").trim();

// Code first, so what looks like a link in it stays. A link's words can have code and one more pair of brackets in them.
const linkOrCode = /```[\s\S]*?(?:```|$)|(!?)\[((?:`[^`\n]*`|[^[\]`]|\[[^[\]]{0,300}\]){0,1000})\]\((?:<[^>\n]*>|[^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?\)|`[^`\n]+`/g;

// Markdown with its marks, but only the words of its links and no pictures: to a model, addresses are longer than the
// text and say nothing.
export const withoutAddresses = (text: string): string =>
  text.replaceAll(linkOrCode, (all: string, picture: string | undefined, words: string | undefined) => (words === undefined ? all : picture ? "" : words.replaceAll(pictures, "")));
