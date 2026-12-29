// Reads C and C++ text just far enough to place new code in it: which braces are namespaces, classes and function
// bodies, and where a statement starts and ends. Not a parser: clangd answers what needs one.

export interface Block {
  kind: "namespace" | "class" | "other";
  // A namespace's ("a::b") or class's name, "" for others.
  name: string;
  // class, struct or union.
  keyword: string;
  // Where its statement starts, and its braces.
  start: number;
  open: number;
  close: number;
  parent: Block | null;
  template: boolean;
}
export interface Scan {
  text: string;
  // The text with comments, strings and preprocessor lines blanked, as long as the text itself.
  code: string;
  blocks: Block[];
}

const spaces = (text: string) => text.replace(/[^\n]/g, " ");

export function blanked(text: string): string {
  const pieces = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|R"([^()\\\s]{0,16})\([\s\S]*?\)\1"|"(?:\\[\s\S]|[^"\\\n])*"|(?<![0-9a-fA-F])'(?:\\[\s\S]|[^'\\\n])*'/g;
  const plain = text.replace(pieces, (piece) => (piece.startsWith("/") ? spaces(piece) : `${piece[0] === "R" ? " " : piece[0]}${spaces(piece.slice(1, -1))}${piece[piece.length - 1]}`));
  return plain.replace(/^[ \t]*#(?:\\\r?\n|[^\n])*/gm, spaces);
}

const label = /^\s*(?:(?:public|protected|private|signals)(?:\s+\w+)?\s*:(?!:)\s*)+/;
const classHead = /(?:^|[\s>])(class|struct|union)\s+(?:\[\[[^\]]*\]\]\s*|alignas\s*\([^)]*\)\s*|[A-Z_][A-Z0-9_]*(?:\s*\([^)]*\))?\s+)*([A-Za-z_][\w:]*)(?:\s*<[^{]*>)?\s*(?:final\s*)?(?::(?!:)[^{]*)?$/;

export function scan(text: string): Scan {
  const code = blanked(text);
  const blocks: Block[] = [];
  let parent = null as Block | null;
  let parens = 0;
  let start = 0;
  // Braces inside parentheses (a lambda as an argument) keep the count of those around them.
  const outer: number[] = [];
  for (let at = 0; at < code.length; at++) {
    const char = code[at];
    if (char === "(") parens++;
    else if (char === ")") parens = Math.max(0, parens - 1);
    else if (char === ";" && parens === 0) start = at + 1;
    else if (char === "{") {
      const head = code.slice(start, at);
      const skipped = label.exec(head)?.[0].length ?? 0;
      const said = head.slice(skipped).trim();
      const namespace = /(?:^|\s)namespace(?:\s+(?:\[\[[^\]]*\]\]\s*)?([\w:]+))?\s*$/.exec(said) ?? (/^extern\s+"\s*"$/.test(said) ? ["", ""] : null);
      const type = parens === 0 && !/(^|\s)enum\s/.test(said) ? classHead.exec(said) : null;
      const block: Block = {
        kind: namespace ? "namespace" : type ? "class" : "other", name: namespace?.[1] ?? type?.[2] ?? "", keyword: type?.[1] ?? "",
        start: start + skipped + (head.slice(skipped).length - head.slice(skipped).trimStart().length), open: at, close: code.length, parent, template: /^template\s*</.test(said),
      };
      blocks.push(block);
      parent = block;
      outer.push(parens);
      parens = 0;
      start = at + 1;
    } else if (char === "}") {
      if (parent) parent.close = at;
      parent = parent?.parent ?? null;
      parens = outer.pop() ?? 0;
      if (parens === 0) start = at + 1;
    }
  }
  return { text, code, blocks };
}

// The innermost block around a place, and those around that one.
export function around(scanned: Scan, offset: number): Block[] {
  let inner: Block | null = null;
  for (const block of scanned.blocks) if (block.open < offset && offset <= block.close) inner = block;
  const result: Block[] = [];
  for (let block = inner; block; block = block.parent) result.push(block);
  return result;
}
// The function body around a place: the outermost block below namespaces and classes.
export function functionAround(scanned: Scan, offset: number): Block | null {
  return around(scanned, offset).filter((block) => block.kind === "other").pop() ?? null;
}
// The names of the namespaces and classes around a block, outermost first.
export function pathOf(block: Block | null): string[] {
  const names: string[] = [];
  for (let at = block; at; at = at.parent) if (at.kind !== "other" && at.name) names.unshift(...at.name.split("::"));
  return names;
}

// The statement or declaration a place is in, without the access label before it; `end` is at its ; or {.
export function statementAt(code: string, offset: number): { start: number; end: number } {
  let start = offset;
  let depth = 0;
  for (; start > 0; start--) {
    const char = code[start - 1];
    if (char === ")") depth++;
    else if (char === "(") depth--;
    else if (depth <= 0 && (char === ";" || char === "{" || char === "}")) break;
  }
  const head = code.slice(start, offset);
  start += label.exec(head)?.[0].length ?? 0;
  start += code.slice(start).length - code.slice(start).trimStart().length;
  let end = start;
  depth = 0;
  for (; end < code.length; end++) {
    const char = code[end];
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (depth <= 0 && (char === ";" || char === "{" || char === "}")) break;
  }
  return { start, end };
}

const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
// The bracket that closes the one at `open`, or -1.
export function closing(code: string, open: number): number {
  const stack: string[] = [];
  for (let at = open; at < code.length; at++) {
    const char = code[at];
    if (pairs[char]) stack.push(pairs[char]);
    else if (char === ")" || char === "]" || char === "}") {
      if (stack.pop() !== char) return -1;
      if (!stack.length) return at;
    }
  }
  return -1;
}
// The pieces between top-level commas, as offsets. `angles`: also keep <...> together, as in parameter lists.
export function pieces(code: string, from: number, to: number, angles = false): { start: number; end: number }[] {
  const result: { start: number; end: number }[] = [];
  let depth = 0;
  let start = from;
  const add = (end: number) => {
    const piece = code.slice(start, end);
    if (piece.trim()) result.push({ start: start + piece.length - piece.trimStart().length, end: start + piece.trimEnd().length });
  };
  for (let at = from; at < to; at++) {
    const char = code[at];
    if ("([{".includes(char) || (angles && char === "<")) depth++;
    else if (")]}".includes(char) || (angles && char === ">" && code[at - 1] !== "-")) depth--;
    else if (char === "," && depth === 0) {
      add(at);
      start = at + 1;
    }
  }
  add(to);
  return result;
}

export const lineStart = (text: string, offset: number) => text.lastIndexOf("\n", offset - 1) + 1;
export const indentAt = (text: string, offset: number) => /^[ \t]*/.exec(text.slice(lineStart(text, offset)))![0];

// How a file is written: its indentation, whether pointers stick to the type (int* x), and braces on their own line.
export interface Style { unit: string; left: boolean; ownLine: boolean }
const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;
export function styleOf({ text, code }: Scan, fallback: string): Style {
  const leading = text.split("\n").filter((line) => line.trim() && !/^\s*\*/.test(line)).map((line) => /^[ \t]*/.exec(line)![0]).filter(Boolean);
  const widths = leading.filter((space) => !space.includes("\t")).map((space) => space.length).filter((width) => width > 1);
  const unit = leading.some((space) => space.startsWith("\t")) ? "\t" : widths.length ? " ".repeat(widths.reduce((a, b) => Math.min(a, b))) : fallback;
  return { unit, left: count(code, /\w[*&]+ \w/g) > count(code, /\w [*&]+\w/g), ownLine: count(code, /\)[^\n;{}]*\n\s*\{/g) > count(code, /\)[^\n;{}]*\{/g) };
}
