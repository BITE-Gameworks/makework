// Reads JSON5: JSON with comments, trailing commas, keys without quotes, single quotes and more ways to write numbers.

const word = /[\p{L}\p{N}_$]/u;
const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };

export function parseJson5(text: string): unknown {
  let at = text.startsWith("﻿") ? 1 : 0;

  const fail: (what: string) => never = (what) => {
    throw new Error(`Line ${text.slice(0, at).split("\n").length}: ${what}`);
  };
  const skip = () => {
    for (;;) {
      while (/\s/.test(text[at] ?? "")) at++;
      if (text.startsWith("//", at)) {
        const end = text.indexOf("\n", at);
        at = end < 0 ? text.length : end;
      } else if (text.startsWith("/*", at)) {
        const end = text.indexOf("*/", at + 2);
        if (end < 0) fail("a comment doesn't end.");
        at = end + 2;
      } else return;
    }
  };
  const string = (): string => {
    const quote = text[at++];
    let out = "";
    for (;;) {
      const char = text[at++];
      if (char === undefined || char === "\n") return fail("a text has no closing quote.");
      if (char === quote) return out;
      if (char !== "\\") {
        out += char;
        continue;
      }
      const next = text[at++] ?? "";
      if (next === "u" || next === "x") {
        const digits = text.slice(at, at + (next === "u" ? 4 : 2));
        if (!/^[0-9a-f]+$/i.test(digits)) fail("an escape isn't a character code.");
        out += String.fromCharCode(parseInt(digits, 16));
        at += digits.length;
      } else if (next === "\r" && text[at] === "\n") at++;
      else if (next !== "\n" && next !== "\r") out += escapes[next] ?? next;
    }
  };
  const bare = (): string => {
    const start = at;
    while (word.test(text[at] ?? "")) at++;
    return text.slice(start, at);
  };
  const list = (end: string, item: () => void) => {
    at++;
    for (skip(); text[at] !== end; skip()) {
      item();
      skip();
      if (text[at] === ",") at++;
      else if (text[at] !== end) fail(`expected "," or "${end}".`);
    }
    at++;
  };
  const value = (): unknown => {
    skip();
    const char = text[at];
    if (char === "{") {
      const entries: [string, unknown][] = [];
      list("}", () => {
        const key = text[at] === '"' || text[at] === "'" ? string() : bare();
        skip();
        if (text[at] !== ":") fail(`expected ":" after "${key}".`);
        at++;
        if (entries.some(([other]) => other === key)) fail(`"${key}" is there twice.`);
        entries.push([key, value()]);
      });
      return Object.fromEntries(entries);
    }
    if (char === "[") {
      const items: unknown[] = [];
      list("]", () => items.push(value()));
      return items;
    }
    if (char === '"' || char === "'") return string();
    const number = /[+-]?(?:0x[0-9a-f]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/iy;
    number.lastIndex = at;
    const match = number.exec(text)?.[0];
    if (match) {
      at += match.length;
      const sign = match.startsWith("-") ? -1 : 1;
      return sign * Number(match.replace(/^[+-]/, ""));
    }
    const name = bare();
    if (name === "true") return true;
    if (name === "false") return false;
    if (name === "null") return null;
    return fail(name ? `"${name}" needs quotes.` : "a value is missing.");
  };

  const result = value();
  skip();
  if (at < text.length) fail("there is more after the end.");
  return result;
}
