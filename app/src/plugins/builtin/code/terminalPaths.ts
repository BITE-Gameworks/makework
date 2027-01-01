// File paths in a terminal's output, as programs and agents print them.
const extensions = "(?:png|jpe?g|gif|webp|svg|bmp|avif|mp4|webm|mov|mp3|wav|ogg|md|markdown|txt|log|json|jsonc|ya?ml|toml|csv|tsv|xml|html?|css|[cm]?[jt]sx?|rs|py|go|java|kt|cs|cpp|hpp|[ch]|rb|php|lua|gd|sh|sql)";
// ./out/shot.png, docs/README.md, /home/me/a.txt.
const plain = new RegExp(String.raw`(?:~\/|\.{1,2}\/|\/)?(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*\.${extensions}\b`, "g");
const ends = String.raw`\.${extensions}(?![\w/-]|\.\w)`;
// With spaces, a path needs a clear start: quotes around it, or the root or home folder.
const quoted = String.raw`(?<=(["'\x60]))[^"'\x60\s][^"'\x60]*?${ends}(?=\1)`;
const rooted = String.raw`(?<![\w@.+~/\\-])~?\/(?:[\w@.+/~-]|\\ | (?=[\w@.+~-]))*?${ends}`;
const spaced = new RegExp(`${quoted}|${rooted}`, "g");
const finished = new RegExp(ends);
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
  const goesOn = word.includes("/") || finished.test(word);
  const open = unfinished.exec(above);
  return goesOn && !!open && !finished.test(open[0]) && above.length + 1 + word.length > room;
}

// What is read of a terminal (xterm's `Terminal`).
export interface ScreenText {
  cols: number;
  rows: number;
  buffer: { active: { viewportY: number; getLine(y: number): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined } };
}

export type Cell = { x: number; y: number };
const pathChar = /[\w@.+\/~-]/;
// How many rows above and below a row are read with it. A program can print one line of any length.
const joinedRows = 8;

// The text around buffer line `line` (1-based) that reads as one line: rows the terminal wrapped, and rows a program
// broke itself (agents' TUIs) where a path runs to the right edge and goes on at the start of the next row after its
// indent, or was broken at a space in it. `cells` gives each character's cell, `last` the last row read.
export function logicalLine(term: ScreenText, line: number): { text: string; cells: Cell[]; last: number } {
  const buffer = term.buffer.active;
  const row = (y: number) => buffer.getLine(y - 1)?.translateToString(false) ?? "";
  // What stands between row `y` and the next one: nothing or a space when it goes on there, null when it doesn't.
  const joint = (y: number): "" | " " | null => {
    const next = buffer.getLine(y);
    if (!next) return null;
    if (next.isWrapped) return "";
    const above = row(y).trimEnd();
    const below = row(y + 1).trimStart();
    if (above.length >= term.cols - 2 && pathChar.test(above.at(-1) ?? "") && pathChar.test(below[0] ?? "")) return "";
    return brokenAtSpace(above, below, term.cols) ? " " : null;
  };
  let first = line;
  while (first > 1 && line - first < joinedRows && joint(first - 1) !== null) first--;
  let last = line;
  while (last - line < joinedRows && joint(last) !== null) last++;
  let text = "";
  const cells: Cell[] = [];
  for (let y = first; y <= last; y++) {
    const wrapped = y > first && buffer.getLine(y - 1)?.isWrapped;
    let part = y === last ? row(y).trimEnd() : row(y);
    let from = 0;
    if (y > first && !wrapped) from = part.length - part.trimStart().length;
    if (y < last && !buffer.getLine(y)?.isWrapped) part = part.trimEnd();
    for (let i = from; i < part.length; i++) {
      text += part[i];
      cells.push({ x: i + 1, y });
    }
    if (y < last && joint(y) === " ") {
      text += " ";
      cells.push({ x: part.length, y });
    }
  }
  return { text, cells, last };
}

// The paths on the visible screen. Rows that read as one line are read together, not again for each of them.
export function* pathsOnScreen(term: ScreenText): Generator<PrintedPath> {
  const top = term.buffer.active.viewportY;
  for (let y = top + 1; y <= top + term.rows;) {
    const { text, last } = logicalLine(term, y);
    yield* pathsIn(text);
    y = last + 1;
  }
}
