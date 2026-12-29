// Markdown as the words a reader sees: without its marks, addresses and pictures.
export const plain = (text: string) => text
  .replaceAll(/!\[[^\]\n]*\]\([^)\n]*\)?/g, "").replaceAll(/\[([^\]\n]*)\]\([^)\n]*\)?/g, "$1").replaceAll(/<\/?[a-z][^>\n]*>|&\w+;/gi, " ")
  .replaceAll(/[`*|]+|^#+\s|^>\s/gm, "").replaceAll(/\s+/g, " ").trim();
