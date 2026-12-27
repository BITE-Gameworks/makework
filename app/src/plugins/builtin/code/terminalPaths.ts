// File paths in a terminal's output, as programs and agents print them.
const extensions = "(?:png|jpe?g|gif|webp|svg|bmp|avif|mp4|webm|mov|mp3|wav|ogg|md|markdown|txt|log|json|jsonc|ya?ml|toml|csv|tsv|xml|html?|css|[cm]?[jt]sx?|rs|py|go|java|kt|cs|cpp|hpp|[ch]|rb|php|lua|gd|sh|sql)";
// ./out/shot.png, docs/README.md, /home/me/a.txt.
const plain = new RegExp(String.raw`(?:~\/|\.{1,2}\/|\/)?(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*\.${extensions}\b`, "g");
const ends = String.raw`\.${extensions}(?![\w/-]|\.\w)`;
// With spaces, a path needs a clear start: quotes around it, or the root or home folder.
const quoted = String.raw`(?<=(["'\x60]))[^"'\x60\s][^"'\x60]*?${ends}(?=\1)`;
const rooted = String.raw`(?<![\w@.+~/\\-])~?\/(?:[\w@.+/~-]|\\ | (?=[\w@.+~-]))*?${ends}`;
const spaced = new RegExp(`${quoted}|${rooted}`, "g");
const unfinished = /(?:^|[\s"'`(])~?\/[\w@.+~-][\w@.+/~ -]*$/;

export interface PrintedPath {
  index: number;
  text: string;
  // What it may name, most likely first: "/bin/cat a.png" reads as one path with a space until no such file is found.
  paths: string[];
}

const plainIn = (text: string, offset = 0): PrintedPath[] =>
  [...text.matchAll(plain)].map((m) => ({ index: offset + m.index, text: m[0], paths: [m[0]] }));

export function pathsIn(text: string): PrintedPath[] {
  const found: PrintedPath[] = [];
  let from = 0;
  for (const match of text.matchAll(spaced)) {
    if (!match[0].includes(" ")) continue;
    found.push(...plainIn(text.slice(from, match.index), from));
    const inside = plainIn(match[0]).map((p) => p.text);
    found.push({ index: match.index, text: match[0], paths: [...new Set([match[0].replaceAll("\\ ", " "), ...inside.reverse()])] });
    from = match.index + match[0].length;
  }
  return [...found, ...plainIn(text.slice(from), from)];
}

// Whether a program broke a path with spaces at one of them: `above` ends inside a path, and the first word of
// `below`, which goes on with it, had no room left on a row of `columns`.
export function brokenAtSpace(above: string, below: string, columns: number): boolean {
  const word = /^\S*/.exec(below)![0];
  const room = columns - 4;
  const goesOn = word.includes("/") || new RegExp(ends).test(word);
  const open = unfinished.exec(above);
  return goesOn && !!open && !new RegExp(ends).test(open[0]) && above.length + 1 + word.length > room;
}
