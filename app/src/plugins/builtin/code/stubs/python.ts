// Missing Python code, written by fixed rules: a function or method that is called but nowhere defined, and the
// abstract methods a class still has to implement. Pyright names them; it has no fixes for them.
import { offsetAt, positionAt, type CodeFix, type FileEdits, type FixSource } from "../fixes";
import type { LspDiagnostic, LspLocation, LspTextEdit } from "../lsp";
import { closing, pieces } from "./scan";

const spaces = (text: string) => text.replace(/[^\n]/g, " ");
// The text with comments and what is in strings blanked, as long as the text itself.
export const blankedPython = (text: string) =>
  text.replace(/#[^\n]*|("""|''')(?:\\[\s\S]|(?!\1)[\s\S])*(?:\1|$)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g,
    (piece) => (piece.startsWith("#") ? spaces(piece) : `${piece[0]}${spaces(piece.slice(1, -1))}${piece[piece.length - 1]}`));

interface Source { uri: string; text: string; code: string; unit: string }
interface Line { start: number; end: number; indent: string; blank: boolean }
const sourceFrom = (uri: string, text: string, fallback: string): Source => {
  const code = blankedPython(text);
  return { uri, text, code, unit: /^([ \t]+)\S/m.exec(code)?.[1] ?? (fallback || "    ") };
};
function linesOf({ text, code }: Source): Line[] {
  let start = 0;
  let depth = 0;
  return code.split("\n").map((line, index, all) => {
    const from = start;
    start += line.length + (index < all.length - 1 ? 1 : 0);
    // Lines inside brackets or strings carry on the statement above.
    const carried = depth > 0 || (line.trim() === "" && text.slice(from, from + line.length).trim() !== "" && !/^\s*#/.test(text.slice(from, from + line.length)));
    for (const char of line) {
      if ("([{".includes(char)) depth++;
      else if (")]}".includes(char)) depth = Math.max(0, depth - 1);
    }
    return { start: from, end: from + line.length, indent: /^[ \t]*/.exec(text.slice(from, from + line.length))![0], blank: carried || line.trim() === "" };
  });
}

const reserved = new Set(("False None True and as assert async await break class continue def del elif else except finally for from global if import in is "
  + "lambda nonlocal not or pass raise return try while with yield self cls").split(" "));
export function pythonParameters(source: Source, open: number): string[] {
  const taken = new Set<string>();
  return pieces(source.code, open + 1, closing(source.code, open)).map(({ start, end }, index) => {
    const text = source.text.slice(start, end);
    if (text.startsWith("**")) return "**kwargs";
    if (text.startsWith("*")) return "*args";
    const found = /^(\w+)\s*=(?!=)/.exec(text)?.[1] ?? /^(?:.*\.)?([A-Za-z_]\w*)(?:\(\s*\))?$/s.exec(text)?.[1]?.replace(/^(?:get_|_+)(?=\w)/, "") ?? "";
    const name = found && !reserved.has(found) && !taken.has(found) && !/^[A-Z]/.test(found) ? found : `arg${index + 1}`;
    taken.add(name);
    return name;
  });
}
const stub = (head: string, indent: string, unit: string, decorators: string[] = []) =>
  `${decorators.map((decorator) => `${indent}${decorator}\n`).join("")}${indent}${head}:\n${indent}${unit}raise NotImplementedError`;

// A new function above the function, class or statement a place is in.
function above(source: Source, offset: number, code: string): LspTextEdit {
  const lines = linesOf(source);
  let at = lines.findIndex((line) => offset <= line.end);
  while (at > 0 && (lines[at].blank || lines[at].indent !== "" || /^(elif|else|except|finally)\b/.test(source.code.slice(lines[at].start)))) at--;
  // Its decorators and the comment above it stay with it.
  while (at > 0 && /^[@#]/.test(source.text.slice(lines[at - 1].start))) at--;
  const position = positionAt(source.text, lines[at].start);
  const before = source.text.slice(0, lines[at].start);
  const gap = before.trim() === "" || /\n\s*\n\s*\n$/.test(before) ? "" : before.endsWith("\n\n") ? "\n" : "\n\n";
  return { range: { start: position, end: position }, newText: `${gap}${code}\n\n\n` };
}
const atEnd = ({ text }: Source, code: string): LspTextEdit => {
  const end = text.trimEnd().length;
  return { range: { start: positionAt(text, end), end: positionAt(text, text.length) }, newText: `${end ? "\n\n\n" : ""}${code}\n` };
};

interface ClassPlace { source: Source; name: string; indent: string; start: number; colon: number; end: number; bases: { name: string; at: number }[] }
function classIn(source: Source, name: string): ClassPlace | null {
  const head = new RegExp(`^([ \\t]*)class[ \\t]+${name}\\b`, "m").exec(source.code);
  if (!head) return null;
  const after = head.index + head[0].length;
  const open = /^\s*(\[[^\]]*\]\s*)?\(/.exec(source.code.slice(after));
  const from = open ? after + open[0].length - 1 : -1;
  const close = open ? closing(source.code, from) : after;
  const colon = source.code.indexOf(":", Math.max(close, after));
  if (colon < 0 || close < 0) return null;
  const indent = head[1];
  let end = source.code.indexOf("\n", colon);
  if (end < 0) end = source.code.length;
  for (const line of linesOf(source)) {
    if (line.start <= colon) continue;
    if (!line.blank && line.indent.length <= indent.length) break;
    if (source.text.slice(line.start, line.end).trim() && (!/^\s*#/.test(source.text.slice(line.start, line.end)) || line.indent.length > indent.length)) end = line.end;
  }
  const bases = open ? pieces(source.code, from + 1, close).filter((piece) => !source.code.slice(piece.start, piece.end).includes("=")).map((piece) => {
    const text = source.code.slice(piece.start, piece.end).replace(/\[[\s\S]*$/, "").trimEnd();
    return { name: text.split(".").pop()!.trim(), at: piece.start + text.length - 1 };
  }) : [];
  return { source, name, indent, start: head.index, colon, end, bases };
}
// New methods at the end of a class; a body of only `pass` or `...` makes room for them.
function intoClass(place: ClassPlace, methods: (indent: string) => string): LspTextEdit {
  const { text, code, unit } = place.source;
  const body = code.slice(place.colon + 1, place.end);
  const indent = /\n([ \t]+)\S/.exec(body)?.[1] ?? place.indent + unit;
  const empty = /^\s*(pass|\.\.\.)\s*$/.exec(body);
  const start = empty ? place.colon + 1 + (text.slice(place.colon + 1, place.end).lastIndexOf(empty[1])) : place.end;
  const from = empty ? place.colon + 1 + text.slice(place.colon + 1, start).trimEnd().length : place.end;
  const filled = text.slice(place.colon + 1, from).trim() !== "";
  return { range: { start: positionAt(text, from), end: positionAt(text, place.end) }, newText: `${filled ? "\n" : ""}\n${methods(indent)}` };
}

const locationsOf = (result: unknown): LspLocation[] => (Array.isArray(result) ? result : result ? [result] : [])
  .map((each: any) => ({ uri: each.targetUri ?? each.uri, range: each.targetSelectionRange ?? each.range })).filter((each) => each.uri);

export const pythonFixes: FixSource = async (request) => {
  if (request.language !== "python") return [];
  const open = sourceFrom(request.uri, request.text, request.indent);
  const { code } = open;
  const nameOf = (uri: string) => decodeURIComponent(uri.split("/").pop() ?? "");
  const where = (source: Source) => (source.uri === open.uri ? "" : ` (${nameOf(source.uri)})`);
  const change = (source: Source, edit: LspTextEdit): FileEdits[] => [{ uri: source.uri, edits: [edit], ...(source === open ? {} : { base: source.text }) }];
  const readSource = async (uri: string) => {
    if (uri === open.uri) return open;
    const text = await request.read(uri);
    return text === null ? null : sourceFrom(uri, text, request.indent);
  };
  const ask = async (method: string, source: Source, at: number): Promise<LspLocation[]> =>
    request.server?.request<unknown>(method, { textDocument: { uri: source.uri }, position: positionAt(source.text, at) }).then(locationsOf, () => []) ?? [];
  const classAt = async (name: string, source: Source, at: number, methods: string[]): Promise<ClassPlace | null> => {
    const here = classIn(source, name);
    if (here) return here;
    for (const method of methods) {
      for (const { uri } of await ask(method, source, at)) {
        const found = await readSource(uri);
        const place = found && classIn(found, name);
        if (place) return place;
      }
    }
    return null;
  };
  const openedAfter = (end: number) => { const found = /^\s*\(/.exec(code.slice(end)); return found ? end + found[0].length - 1 : -1; };
  const define = (name: string, params: string[], at: number) => `${/\bawait\s+[\w.]*$/.test(code.slice(0, at)) ? "async " : ""}def ${name}(${params.join(", ")})`;

  const fixes: CodeFix[] = [];
  const add = (diagnostic: LspDiagnostic, title: string, edit: () => Promise<FileEdits[] | null>) => fixes.push({ title, kind: "quickfix", preferred: true, diagnostics: [diagnostic], edit });
  for (const diagnostic of request.diagnostics) {
    const at = offsetAt(request.text, diagnostic.range.start);
    let found: RegExpExecArray | null;
    if ((found = /^"(\w+)" is not defined|^undefined name '(\w+)'/.exec(diagnostic.message))) {
      const name = found[1] ?? found[2];
      const call = openedAfter(at + name.length);
      if (call < 0 || closing(code, call) < 0 || /^[A-Z]/.test(name)) continue;
      add(diagnostic, `Create function '${name}'`, async () => change(open, above(open, at, stub(define(name, pythonParameters(open, call), at), "", open.unit))));
    } else if ((found = /^Cannot access attribute "(\w+)" for class "(type\[)?([\w.]+)\*?\]?/.exec(diagnostic.message))) {
      const [, name, type, full] = found;
      const call = openedAfter(at + name.length);
      if (call < 0 || closing(code, call) < 0) continue;
      const receiver = code.slice(0, at).replace(/\s*\.\s*$/, "").length - 1;
      const place = await classAt(full.split(".").pop()!, open, receiver, ["textDocument/typeDefinition", "textDocument/definition"]);
      if (!place) continue;
      add(diagnostic, `Create method '${name}' in ${place.name}${where(place.source)}`, async () => change(place.source, intoClass(place, (indent) =>
        stub(define(name, [type ? "cls" : "self", ...pythonParameters(open, call)], at), indent, place.source.unit, type ? ["@classmethod"] : []))));
    } else if ((found = /^"(\w+)" is (?:not a known attribute of module|unknown import symbol)/.exec(diagnostic.message))) {
      const name = found[1];
      // An imported name is called further down.
      const used = found[0].includes("import") ? new RegExp(`(?<![\\w.])${name}\\s*\\(`).exec(code)?.index ?? -1 : at;
      const call = used < 0 ? -1 : openedAfter(used + name.length);
      if (call < 0 || closing(code, call) < 0 || /^[A-Z]/.test(name)) continue;
      const before = code.slice(0, at);
      const module = found[0].includes("import") ? /\bfrom\s+[\w.]*(?=\s+import\b[^\n]*$|\s+import\s*\([^)]*$)/.exec(before) : /[\w.]+(?=\s*\.\s*$)/.exec(before);
      const place = module && (await readSource((await ask("textDocument/definition", open, module.index + module[0].length - 1))[0]?.uri ?? ""));
      if (place) add(diagnostic, `Create function '${name}' in ${nameOf(place.uri)}`, async () => change(place, atEnd(place, stub(define(name, pythonParameters(open, call), used), "", place.unit))));
    } else if ((found = /^Cannot instantiate abstract class "(\w+)"/.exec(diagnostic.message))) {
      const missing = [...diagnostic.message.matchAll(/"([\w.]+)\.(\w+)" is not implemented/g)].map(([, owner, name]) => ({ owner: owner.split(".").pop()!, name }));
      const place = await classAt(found[1], open, at, ["textDocument/definition"]);
      if (!place || !missing.length || missing.some((each) => each.owner === place.name)) continue;
      add(diagnostic, `Implement missing methods of '${place.name}'${where(place.source)}`, async () => {
        const methods = await abstractMethods(place, async (source, base) => classAt(base.name, source, base.at, ["textDocument/definition"]));
        for (const { name } of missing) if (!methods.some((method) => method.name === name)) methods.push({ name, head: `def ${name}(self)`, decorators: [] });
        return change(place.source, intoClass(place, (indent) => methods.map((method) => stub(method.head, indent, place.source.unit, method.decorators)).join("\n\n")));
      });
    }
  }
  return fixes;
};

interface Method { name: string; head: string; decorators: string[] }
interface Found extends Method { abstract: boolean; source: Source }
function methodsOf(place: ClassPlace): Found[] {
  const { source } = place;
  const result: Found[] = [];
  const body = source.code.slice(0, place.end);
  const heads = /^([ \t]+)((?:async\s+)?def)\s+(\w+)\s*(?:\[[^\]]*\]\s*)?\(/gm;
  heads.lastIndex = place.colon;
  let own: string | undefined;
  for (let found = heads.exec(body); found; found = heads.exec(body)) {
    own ??= found[1];
    if (found[1] !== own) continue;
    const close = closing(source.code, found.index + found[0].length - 1);
    const colon = source.code.indexOf(":", close);
    if (close < 0 || colon < 0) continue;
    const decorators: string[] = [];
    for (let line = source.text.lastIndexOf("\n", found.index - 1); line > place.colon;) {
      const from = source.text.lastIndexOf("\n", line - 1) + 1;
      const text = source.text.slice(from, line).trim();
      if (!text.startsWith("@")) break;
      decorators.unshift(text);
      line = from - 1;
    }
    result.push({
      name: found[3], head: source.text.slice(found.index, colon).replace(/\s*\n\s*/g, " ").trim(), abstract: decorators.some((each) => /abstract/.test(each)), source,
      decorators: decorators.map((each) => (/abstractproperty/.test(each) ? "@property" : each)).filter((each) => !/abstract/.test(each)),
    });
  }
  return result;
}
// The abstract methods of a class's bases that nothing below them implements.
async function abstractMethods(place: ClassPlace, find: (source: Source, base: ClassPlace["bases"][number]) => Promise<ClassPlace | null>): Promise<Method[]> {
  const settled = new Set(methodsOf(place).map((method) => method.name));
  const missing: Method[] = [];
  const seen = new Set<string>([place.name]);
  const queue: { source: Source; base: ClassPlace["bases"][number] }[] = place.bases.map((base) => ({ source: place.source, base }));
  for (let next = queue.shift(); next && seen.size < 50; next = queue.shift()) {
    if (seen.has(next.base.name)) continue;
    seen.add(next.base.name);
    const parent = await find(next.source, next.base);
    if (!parent) continue;
    for (const method of methodsOf(parent)) {
      if (settled.has(method.name)) continue;
      settled.add(method.name);
      if (method.abstract) missing.push({ ...method, head: method.source === place.source ? method.head : withKnownTypes(method.head, place.source) });
    }
    queue.push(...parent.bases.map((base) => ({ source: parent.source, base })));
  }
  return missing;
}
const builtins = new Set(("int float str bool bytes None list dict set tuple frozenset object type complex bytearray range").split(" "));
// A head for another file, without the types that one doesn't know.
export function withKnownTypes(head: string, source: Source): string {
  const known = (type: string) => /^\s*["']/.test(type) || (blankedPython(type).match(/[A-Za-z_][\w.]*/g) ?? []).every((word) => builtins.has(word) || new RegExp(`\\b${word.split(".")[0]}\\b`).test(source.code));
  const code = blankedPython(head);
  const open = code.indexOf("(");
  const close = closing(code, open);
  if (close < 0) return head;
  const params = pieces(code, open + 1, close).map(({ start, end }) => {
    const text = head.slice(start, end);
    const typed = /^(\*{0,2}\w+)\s*:\s*([\s\S]*?)(\s*=\s*[^=][\s\S]*)?$/.exec(text);
    return !typed || known(typed[2]) ? text : `${typed[1]}${typed[3]?.replace(/^\s*=\s*/, "=") ?? ""}`;
  });
  const result = /^\s*->\s*([\s\S]+)$/.exec(head.slice(close + 1));
  return `${head.slice(0, open)}(${params.join(", ")})${result && known(result[1]) ? ` -> ${result[1].trim()}` : ""}`;
}
