// Missing C and C++ code, written by fixed rules: a function or method that is called but nowhere declared, a method
// defined but missing from its class, the pure virtual methods a class still has to override, and the definition of a
// function that is only declared. clangd finds the places and the types; none of these are among its own fixes.
import { insertAt, offsetAt, positionAt, serverFixes, type CodeFix, type FileEdits, type FixRequest, type FixSource } from "../fixes";
import type { LspDiagnostic, LspLocation, LspPosition } from "../lsp";
import { declared, parameter, signatureOf, typeOf, valueType, type AstNode, type Type } from "./cppTypes";
import { around, closing, functionAround, indentAt, lineStart, pathOf, pieces, scan, statementAt, styleOf, type Block, type Scan, type Style } from "./scan";

const header = /\.(h|hh|hpp|hxx|h\+\+|inl|ipp|tpp)$/i;
const sourceEndings = ["cpp", "cc", "cxx", "c++", "c"];
const nameOf = (uri: string) => decodeURIComponent(uri.split("/").pop() ?? "");
const simple = (name: string) => name.replace(/<.*$/s, "").split("::").pop()!;

interface ClassPlace { uri: string; scanned: Scan; block: Block }

function classIn(uri: string, scanned: Scan, name: string): ClassPlace | null {
  const full = name.replace(/<.*$/s, "").replaceAll("(anonymous namespace)::", "");
  const found = scanned.blocks.filter((block) => block.kind === "class" && simple(block.name) === simple(full));
  const block = found.find((each) => pathOf(each).join("::") === full) ?? found.find((each) => pathOf(each).join("::").endsWith(full)) ?? found[0];
  return block ? { uri, scanned, block } : null;
}

const locationsOf = (result: unknown): LspLocation[] => (Array.isArray(result) ? result : result ? [result] : [])
  .map((each: any) => ({ uri: each.targetUri ?? each.uri, range: each.targetSelectionRange ?? each.range })).filter((each) => each.uri && each.range);
const readScan = async (request: FixRequest, open: Scan, uri: string) => {
  if (uri === request.uri) return open;
  const text = await request.read(uri);
  return text === null ? null : scan(text);
};

// A class's body, in the open file or in another one of the channel. `from`: something of that type.
async function findClass(request: FixRequest, open: Scan, name: string, from?: LspPosition): Promise<ClassPlace | null> {
  const here = classIn(request.uri, open, name);
  if (here) return here;
  const server = request.server!;
  const look = async (locations: LspLocation[]) => {
    for (const { uri } of locations) {
      const scanned = await readScan(request, open, uri);
      const place = scanned && classIn(uri, scanned, name);
      if (place) return place;
    }
    return null;
  };
  const ask = (method: string, params: object) => server.request<unknown>(method, params).then(locationsOf, () => []);
  if (from) {
    const at = { textDocument: { uri: request.uri }, position: from };
    const place = (await look(await ask("textDocument/typeDefinition", at))) ?? (await look(await ask("textDocument/definition", at)));
    if (place) return place;
  }
  const symbols = await server.request<{ name: string; kind: number; location: LspLocation }[] | null>("workspace/symbol", { query: simple(name) }).catch(() => null);
  // LSP's symbol kinds: 5 a class, 23 a struct.
  return look((symbols ?? []).filter((symbol) => symbol.name === simple(name) && (symbol.kind === 5 || symbol.kind === 23)).map((symbol) => symbol.location));
}

// The .cpp of a header, when the channel has it.
async function sourceOf(request: FixRequest, open: Scan, uri: string): Promise<{ uri: string; scanned: Scan } | null> {
  const folder = uri.slice(0, uri.lastIndexOf("/"));
  const stem = uri.slice(folder.length + 1).replace(/\.[^.]+$/, "");
  const known = await request.server!.request<string | null>("textDocument/switchSourceHeader", { uri }).catch(() => null);
  const parent = folder.slice(0, folder.lastIndexOf("/"));
  const guesses = [folder, `${parent}/src`, `${folder}/src`].flatMap((place) => sourceEndings.map((ending) => `${place}/${stem}.${ending}`));
  for (const guess of [...(known ? [known] : []), ...guesses]) {
    if (header.test(guess) || guess === uri) continue;
    const scanned = await readScan(request, open, guess);
    if (scanned) return { uri: guess, scanned };
  }
  return null;
}

const returnText = (type: Type | null, style: Style, name: string) => declared(type ? valueType(type).shown : "void", name, style);
const isReference = (type: string) => /&\s*$/.test(type);

// A body that compiles until someone writes the real one.
function withBody(signature: string, returns: string, options: { indent: string; style: Style; c?: boolean }): string {
  const { indent, style, c } = options;
  const type = returns.trim();
  const value = type === "" || type === "void" || isReference(type) ? "" : !c ? "return {};" : /\b(struct|union)\b[^*]*$/.test(type) ? `return (${type}){0};` : "return 0;";
  const inside = indent + style.unit;
  return `${indent}${signature}${style.ownLine ? `\n${indent}` : " "}{\n${inside}// TODO: implement\n${value ? `${inside}${value}\n` : ""}${indent}}`;
}

// --- Where new code goes

// New code above a function, over the comment that belongs to it.
function above(scanned: Scan, offset: number, code: (indent: string) => string) {
  const { text } = scanned;
  const indent = indentAt(text, offset);
  let at = lineStart(text, offset);
  while (at > 0) {
    const previous = lineStart(text, at - 1);
    if (!/^\s*(\/\/|\/\*|\*)/.test(text.slice(previous, at))) break;
    at = previous;
  }
  const crowded = at > 0 && !/(^|\n)[ \t]*\r?\n$|\{[ \t]*\r?\n$/.test(text.slice(0, at));
  return insertAt(text, at, `${crowded ? "\n" : ""}${code(indent)}\n\n`);
}

// New members at the end of a class's section: the public one, or for something only the class itself uses its
// private one, when it has one.
function intoClass({ scanned, block }: ClassPlace, members: (indent: string) => string, inside = false) {
  const { text, code } = scanned;
  const sections: { access: string; start: number; end: number }[] = [{ access: block.keyword === "class" ? "private" : "public", start: block.open + 1, end: block.close }];
  let depth = 0;
  for (let at = block.open + 1; at < block.close; at++) {
    if ("{(".includes(code[at])) depth++;
    else if ("})".includes(code[at])) depth--;
    const label = depth === 0 && !/\w/.test(code[at - 1]) ? /^(public|protected|private)\b[^:;{}()]*:(?!:)/.exec(code.slice(at, at + 60)) : null;
    if (!label) continue;
    sections[sections.length - 1].end = at;
    sections.push({ access: label[1], start: at + label[0].length, end: block.close });
    at += label[0].length - 1;
  }
  const filled = (section: { start: number; end: number }) => code.slice(section.start, section.end).trim() !== "";
  const own = indentAt(text, block.start);
  const style = styleOf(scanned, "  ");
  const first = /\n([ \t]*)(?!(?:public|protected|private|signals)\b)[^\s}]/.exec(code.slice(block.open, block.close));
  const indent = first && first[1].length > own.length ? first[1] : own + style.unit;
  const pick = (access: string) => {
    const those = sections.filter((section, index) => section.access === access && (index > 0 || filled(section)));
    return those.filter((section) => code.slice(section.start, section.end).includes("(")).pop() ?? those.pop();
  };
  const section = (inside ? pick("private") : undefined) ?? pick("public") ?? (block.keyword === "class" ? undefined : sections[0]);
  const from = section ? section.start : block.open + 1;
  const end = section ? section.end : block.close;
  const last = from + text.slice(from, end).trimEnd().length;
  const rest = text.slice(last, end);
  // The brace or label after it keeps its own line.
  const tail = rest.includes("\n") ? "" : `\n${own}`;
  const label = section ? "" : `${last > block.open + 1 ? "\n" : ""}\n${own}public:`;
  return {
    range: { start: positionAt(text, last), end: positionAt(text, rest.includes("\n") ? last : end) },
    newText: `${label}\n${members(indent)}${tail}`,
  };
}

// A definition after the last one of its class (or, for a function, at the end of its namespace), with the name it has
// to go by there.
function definitionPlace(scanned: Scan, path: string[], owner: string | null, code: (indent: string, qualifier: string) => string) {
  const { text, code: plain } = scanned;
  const outside = scanned.blocks.filter((block) => block.kind === "other" && (!block.parent || block.parent.kind === "namespace"));
  if (owner) {
    const mine = new RegExp(`((?:\\w+\\s*::\\s*)*${owner}\\s*::\\s*)(?:~?\\w+|operator[^(]+)\\s*\\(`);
    const last = [...outside].reverse().find((block) => mine.test(plain.slice(block.start, block.open)));
    if (last) {
      const crowded = /^[ \t]*\r?\n[ \t]*[^\s}]/.test(text.slice(last.close + 1));
      return insertAt(text, last.close + 1, `\n\n${code(indentAt(text, last.start), mine.exec(plain.slice(last.start, last.open))![1])}${crowded ? "\n" : ""}`);
    }
  }
  const spaces = owner ? path.slice(0, -1) : path;
  const space = spaces.length ? scanned.blocks.find((block) => block.kind === "namespace" && pathOf(block).join("::") === spaces.join("::")) : undefined;
  if (space) {
    const last = space.open + 1 + text.slice(space.open + 1, space.close).trimEnd().length;
    const first = /\n([ \t]*)\S/.exec(plain.slice(space.open, space.close))?.[1] ?? "";
    return {
      range: { start: positionAt(text, last), end: positionAt(text, last) },
      newText: `\n\n${code(first, owner ? `${owner}::` : "")}${text.slice(last, space.close).includes("\n") ? "" : "\n"}`,
    };
  }
  const end = text.trimEnd().length;
  return { range: { start: positionAt(text, end), end: positionAt(text, text.length) }, newText: `${end ? "\n\n" : ""}${code("", path.map((name) => `${name}::`).join(""))}\n` };
}

// --- Declarations read from text

const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
interface Declaration { returns: string; name: string; params: string[]; after: string }
// A function declaration or a definition's head in its parts, without default values, `virtual` and the like.
export function declarationOf(source: string, name: string): Declaration | null {
  const text = withoutComments(source).replace(/\s+/g, " ").trim();
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const at = new RegExp(`(?:^|[\\s*&:])(${escaped})\\s*\\(`).exec(text);
  if (!at) return null;
  const start = at.index + at[0].indexOf(at[1]);
  const open = at.index + at[0].length - 1;
  const close = closing(text, open);
  if (close < 0) return null;
  const params = pieces(text, open + 1, close, true).map(({ start: from, end }) => {
    let depth = 0;
    for (let i = from; i < end; i++) {
      if ("([{<".includes(text[i])) depth++;
      else if (")]}>".includes(text[i])) depth--;
      else if (text[i] === "=" && depth === 0) return text.slice(from, i).trim();
    }
    return text.slice(from, end);
  });
  return {
    returns: text.slice(0, start).replace(/\[\[[^\]]*\]\]\s*/g, "").replace(/\b(virtual|static|inline|explicit|friend|extern|constexpr)\s+/g, "").replace(/(?:\w+(?:<[^<>]*>)?\s*::\s*)+$/, "").trim(),
    name: at[1], params,
    after: text.slice(close + 1).replace(/=\s*(0|default|delete)\s*$/, "").replace(/\b(override|final)\b/g, "").replace(/\s+/g, " ").trim(),
  };
}
const headOf = ({ returns, params, after }: Declaration, name: string, style: Style) =>
  `${returns ? declared(returns, name, style) : name}(${params.join(", ")})${after ? ` ${after}` : ""}`;
const returnedType = ({ returns, after }: Declaration) => (/->\s*(.+)$/.exec(after)?.[1] ?? returns).trim();

// --- The fixes

// The body around a place, as clangd's syntax tree.
async function treeAround(request: FixRequest, scanned: Scan, offset: number): Promise<AstNode | null> {
  const body = functionAround(scanned, offset);
  const from = body ? body.start : statementAt(scanned.code, offset).start;
  const to = body ? body.close + 1 : statementAt(scanned.code, offset).end;
  return request.server!.request<AstNode | null>("textDocument/ast", {
    textDocument: { uri: request.uri }, range: { start: positionAt(scanned.text, from), end: positionAt(scanned.text, to) },
  }).catch(() => null);
}
const paramsText = (params: Parameters<typeof parameter>[0][], c: boolean, style: Style) => params.map((param) => parameter(param, c, style)).join(", ");

// The class whose code a place is in: a method's body, in the class or outside it.
function classAround(scanned: Scan, offset: number): string | null {
  const blocks = around(scanned, offset);
  const body = functionAround(scanned, offset);
  const outside = body && /((?:\w+::)*\w+)(?:<[^<>()]*>)?::~?\w+\s*\([^{]*$/.exec(scanned.code.slice(body.start, body.open));
  if (outside) return outside[1];
  const own = blocks.find((block) => block.kind === "class");
  return own ? pathOf(own).join("::") : null;
}

function createFunction(request: FixRequest, scanned: Scan, diagnostic: LspDiagnostic, name: string, at: number, open: number): CodeFix {
  const c = request.language === "c";
  return {
    title: `Create function '${name}'`, kind: "quickfix", preferred: true, diagnostics: [diagnostic],
    async edit() {
      const style = styleOf(scanned, request.indent);
      const { params, returns } = signatureOf(scanned, await treeAround(request, scanned, at), at, open);
      const top = around(scanned, at).filter((block) => block.kind !== "namespace").pop();
      const start = top ? top.start : statementAt(scanned.code, at).start;
      // In a template, the types may be its own.
      const template = /^template\s*<([^>]*)>/.exec(scanned.code.slice(start));
      const uses = template && params.some(({ type }) => new RegExp(`\\b(${template[1].split(",").map((each) => each.trim().split(/\s+/).pop()).join("|")})\\b`).test(type.shown));
      const kept = header.test(request.uri) ? "inline " : "static ";
      const signature = `${kept}${returnText(returns, style, name)}(${paramsText(params, c, style) || (c ? "void" : "")})`;
      return [{
        uri: request.uri, edits: [above(scanned, start, (indent) =>
          (uses ? `${indent}${template[0]}\n` : "") + withBody(signature, returns ? valueType(returns).shown : "", { indent, style, c }))],
      }];
    },
  };
}

// A method in its class, with its definition in the class's .cpp or right there.
async function createMethod(request: FixRequest, scanned: Scan, diagnostic: LspDiagnostic, name: string, at: number, open: number, place: ClassPlace, how: { fixed?: boolean; inside?: boolean }): Promise<CodeFix[]> {
  const owner = simple(place.block.name);
  const source = header.test(place.uri) && !place.block.template ? await sourceOf(request, scanned, place.uri) : null;
  const style = styleOf(place.scanned, request.indent);
  const parts = async () => {
    const { params, returns, call, path } = signatureOf(scanned, await treeAround(request, scanned, at), at, open);
    const receiver = typeOf(call?.children?.[0]?.children?.[0])?.shown ?? "";
    const caller = [...path].reverse().find((node) => node.kind === "CXXMethod")?.arcana ?? "";
    const implicit = !how.fixed && scanned.code.slice(0, at).trimEnd().search(/(\.|->|::)$/) < 0;
    const fixed = how.fixed || (implicit && /\)[^']*' static\b/.test(caller));
    const constant = !fixed && (/^const [^*]*\*?$/.test(receiver) || (implicit && /'[^']*\) const[^']*'/.test(caller)));
    const signature = (qualifier: string, from: Style) => `${returnText(returns, from, `${qualifier}${name}`)}(${paramsText(params, false, from)})${constant ? " const" : ""}`;
    return { signature, returns: returns ? valueType(returns).shown : "", fixed };
  };
  const declare = async (body: boolean): Promise<FileEdits> => {
    const { signature, returns, fixed } = await parts();
    const line = `${fixed ? "static " : ""}${signature("", style)}`;
    return { uri: place.uri, base: place.scanned.text, edits: [intoClass(place, (indent) => (body ? withBody(line, returns, { indent, style }) : `${indent}${line};`), how.inside)] };
  };
  const files = place.uri === request.uri && !source ? "" : ` (${nameOf(place.uri)}${source ? ` and ${nameOf(source.uri)}` : ""})`;
  return [{
    title: `Create method '${name}' in ${owner}${files}`, kind: "quickfix", preferred: true, diagnostics: [diagnostic],
    async edit() {
      if (!source) return [await declare(true)];
      const { signature, returns } = await parts();
      const theirs = styleOf(source.scanned, request.indent);
      const definition = definitionPlace(source.scanned, pathOf(place.block), owner, (indent, qualifier) => withBody(signature(qualifier, theirs), returns, { indent, style: theirs }));
      return [await declare(false), { uri: source.uri, base: source.scanned.text, edits: [definition] }];
    },
  }, {
    title: `Declare '${name}' in ${owner}${place.uri === request.uri ? "" : ` (${nameOf(place.uri)})`}`, kind: "quickfix", diagnostics: [diagnostic],
    edit: async () => [await declare(false)],
  }];
}

// A method's definition whose class doesn't declare it.
function declareMethod(scanned: Scan, diagnostic: LspDiagnostic, name: string, at: number, place: ClassPlace, here: boolean): CodeFix | null {
  const { start } = statementAt(scanned.code, at);
  const open = scanned.code.indexOf("(", at);
  const close = open < 0 ? -1 : closing(scanned.code, open);
  if (close < 0 || /^template\b/.test(scanned.code.slice(start))) return null;
  // Up to its body, or a constructor's initializers.
  const end = close + 1 + scanned.code.slice(close + 1).search(/[;{]|:(?!:)/);
  const declaration = declarationOf(scanned.text.slice(start, Math.max(end, close + 1)), name);
  if (!declaration) return null;
  return {
    title: `Declare '${name}' in ${simple(place.block.name)}${here ? "" : ` (${nameOf(place.uri)})`}`, kind: "quickfix", preferred: true, diagnostics: [diagnostic],
    edit: async () => [{
      uri: place.uri, base: place.scanned.text,
      edits: [intoClass(place, (indent) => `${indent}${headOf(declaration, name, styleOf(place.scanned, "  "))};`)],
    }],
  };
}

const missingMethod = /^Unimplemented pure virtual method '([^']+)' in '([^']+)'/;
const abstractClass = /\babstract class(?: type)? '([^']+)'|'([^']+)' is an abstract class/;

// Overrides for the pure virtual methods clangd names. It names them once per class, on the first error.
async function implementMissing(request: FixRequest, scanned: Scan, name: string, place: ClassPlace): Promise<FileEdits[] | null> {
  const notes = request.all.flatMap((each) => each.relatedInformation ?? [])
    .flatMap(({ message, location }) => { const found = missingMethod.exec(message); return found && simple(found[2]) === simple(name) ? [{ name: found[1], location }] : []; })
    .filter((note, index, list) => list.findIndex((each) => JSON.stringify(each) === JSON.stringify(note)) === index);
  const style = styleOf(place.scanned, request.indent);
  const bodies: ((indent: string) => string)[] = [];
  for (const note of notes) {
    const base = await readScan(request, scanned, note.location.uri);
    const statement = base && statementAt(base.code, offsetAt(base.text, note.location.range.start));
    const declaration = statement && declarationOf(base.text.slice(statement.start, statement.end), note.name);
    // An interface outside the channel can't be read: clangd writes the overrides then.
    if (!declaration) return overridden(request, place);
    const theirs = around(base, statement.start).filter((block) => block.kind === "namespace");
    const seen = pathOf(place.block).join("::").startsWith(pathOf(theirs[0] ?? null).join("::"));
    const full = seen ? declaration : qualified(declaration, base, pathOf(theirs[0] ?? null).join("::"));
    bodies.push((indent) => withBody(`${headOf(full, note.name, style)} override`, returnedType(full), { indent, style }));
  }
  if (!bodies.length) return overridden(request, place);
  return [{ uri: place.uri, base: place.scanned.text, edits: [intoClass(place, (indent) => bodies.map((body) => body(indent)).join("\n\n"))] }];
}
// Types of the interface's namespace, named in full for a class outside it.
function qualified(declaration: Declaration, base: Scan, space: string): Declaration {
  const types = new Set([...base.code.matchAll(/\b(?:class|struct|union|enum(?:\s+(?:class|struct))?|using)\s+([A-Za-z_]\w*)/g)].map((found) => found[1]));
  const name = (text: string) => text.replace(/(::\s*)?\b([A-Za-z_]\w*)\b/g, (all, scope: string | undefined, word: string) => (!scope && types.has(word) ? `${space}::${word}` : all));
  return { ...declaration, returns: name(declaration.returns), params: declaration.params.map(name), after: name(declaration.after) };
}
// clangd's own "Override pure virtual methods", asked on the class itself (clangd 22 and newer).
async function overridden(request: FixRequest, place: ClassPlace): Promise<FileEdits[] | null> {
  const at = positionAt(place.scanned.text, place.scanned.code.indexOf(place.block.keyword, place.block.start));
  const range = { start: at, end: at };
  const ask = async () => {
    const fixes = await serverFixes({ ...request, uri: place.uri, range, diagnostics: [], all: [] });
    return (await fixes.find((fix) => /override pure virtual/i.test(fix.title))?.edit()) ?? null;
  };
  return place.uri === request.uri ? ask() : request.server!.borrow(place.uri, place.scanned.text, ask);
}

// A definition for what the caret's line only declares.
async function createDefinition(request: FixRequest, scanned: Scan): Promise<CodeFix[]> {
  const { text, code } = scanned;
  const line = offsetAt(text, { line: request.range.start.line, character: 0 });
  const offset = Math.max(offsetAt(text, request.range.start), line + indentAt(text, line).length);
  const blocks = around(scanned, offset);
  if (blocks.some((block) => block.kind === "other" || block.template)) return [];
  const { start, end } = statementAt(code, offset);
  const statement = code.slice(start, end);
  if (code[end] !== ";" || !statement.includes("(") || /^(using|typedef|return|friend|template|extern|static_assert|#)\b/.test(statement)
    || /\b(constexpr|consteval)\b|=\s*(0|default|delete)\s*$/.test(statement)) return [];
  const name = /(~?[A-Za-z_]\w*|operator\s*[^\s(]+(?:\(\s*\))?)\s*\(/.exec(statement);
  const declaration = name && declarationOf(text.slice(start, end), name[1]);
  if (!declaration || reservedCall.test(name[1])) return [];
  const own = blocks.find((block) => block.kind === "class") ?? null;
  // "Panel panel(3);" is a variable, and only a class's own constructor has no type.
  if (!declaration.returns && !(own && name[1].replace("~", "") === simple(own.name))) return [];
  if (!own && declaration.params.some((param) => /^["'\d]/.test(param) || (/^[\w.]+$/.test(param) && !/^(void|int|char|bool|float|double|long|short|unsigned|size_t|[A-Z]\w*|\w+_t)$/.test(param)))) return [];
  const at = positionAt(text, start + name.index);
  const defined = await request.server!.request<unknown>("textDocument/definition", { textDocument: { uri: request.uri }, position: at }).then(locationsOf, () => null);
  if (!defined || defined.some((place) => place.uri !== request.uri || place.range.start.line !== at.line)) return [];
  const source = header.test(request.uri) ? await sourceOf(request, scanned, request.uri) : null;
  const target = source ?? { uri: request.uri, scanned };
  const path = pathOf(own ?? blocks.find((block) => block.kind === "namespace") ?? null);
  const owner = own ? simple(own.name) : null;
  // clangd may not know a .cpp it never opened: a definition there counts too.
  const written = new RegExp(`${owner ? `\\b${owner}\\s*::\\s*` : "\\b"}${name[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\([^;{}]*\\)[^;{}]*\\{`);
  if (written.test(target.scanned.code)) return [];
  const style = styleOf(target.scanned, request.indent);
  const nested = own && new RegExp(`\\b(?:class|struct|union|enum(?:\\s+(?:class|struct))?|using)\\s+${/[A-Za-z_]\w*/.exec(declaration.returns.replace(/^const /, ""))?.[0] ?? "\\0"}\\b`).test(code.slice(own.open, own.close));
  return [{
    title: `Create definition of '${name[1]}'${source ? ` in ${nameOf(source.uri)}` : ""}`, kind: "refactor.rewrite", diagnostics: [],
    edit: async () => [{
      uri: target.uri, base: target.scanned.text,
      edits: [definitionPlace(target.scanned, path, owner, (indent, qualifier) => {
        const returns = nested ? declaration.returns.replace(/[A-Za-z_]\w*/, (word) => (word === "const" ? word : `${qualifier}${word}`)) : declaration.returns;
        const kept = !source && header.test(request.uri) ? "inline " : "";
        return withBody(`${kept}${headOf({ ...declaration, returns }, `${qualifier}${name[1]}`, style)}`, returnedType(declaration), { indent, style, c: request.language === "c" });
      })],
    }],
  }];
}
const reservedCall = /^(if|for|while|switch|sizeof|alignas|decltype|noexcept|defined)$/;

const undeclared = /^Use of undeclared identifier '(\w+)'|^(?:Call to undeclared|Implicit declaration of) function '(\w+)'/;
const noMember = /^No member named '(\w+)' in '([^']+)'/;
const notInClass = /^Out-of-line definition of '([^']+)' does not match any declaration in '([^']+)'/;

export const cppFixes: FixSource = async (request) => {
  if ((request.language !== "c" && request.language !== "cpp") || !request.server) return [];
  const scanned = scan(request.text);
  const { code } = scanned;
  const fixes: CodeFix[] = [];
  for (const diagnostic of request.diagnostics) {
    const at = offsetAt(request.text, diagnostic.range.start);
    const message = diagnostic.message;
    // Its ( when it is called.
    const opened = (name: string) => { const open = /^\s*\(/.exec(code.slice(at + name.length)); return open ? at + name.length + open[0].length - 1 : -1; };
    let found: RegExpExecArray | null;
    if ((found = undeclared.exec(message))) {
      const name = found[1] ?? found[2];
      const open = opened(name);
      if (open < 0 || closing(code, open) < 0 || code.slice(at, at + name.length) !== name) continue;
      fixes.push(createFunction(request, scanned, diagnostic, name, at, open));
      const owner = request.language === "cpp" ? classAround(scanned, at) : null;
      const place = owner && (await findClass(request, scanned, owner));
      if (place) fixes.push(...(await createMethod(request, scanned, diagnostic, name, at, open, place, { inside: true })).map((fix) => ({ ...fix, preferred: false })));
    } else if (request.language === "cpp" && (found = noMember.exec(message))) {
      const open = opened(found[1]);
      const before = /(\.|->|::)\s*$/.exec(code.slice(0, at));
      if (open < 0 || !before || closing(code, open) < 0) continue;
      const receiver = code.slice(0, before.index).trimEnd().length - 1;
      const place = await findClass(request, scanned, found[2], positionAt(request.text, receiver));
      const own = classAround(scanned, at);
      if (place) fixes.push(...await createMethod(request, scanned, diagnostic, found[1], at, open, place, { fixed: before[1] === "::", inside: !!own && simple(own) === simple(found[2]) }));
    } else if ((found = notInClass.exec(message))) {
      const place = await findClass(request, scanned, found[2]);
      const fix = place && declareMethod(scanned, diagnostic, found[1], at, place, place.uri === request.uri);
      if (fix) fixes.push(fix);
    } else if ((found = abstractClass.exec(message))) {
      const name = found[1] ?? found[2];
      const place = await findClass(request, scanned, name, diagnostic.range.start);
      if (place) fixes.push({
        title: `Implement missing methods of '${simple(name)}'${place.uri === request.uri ? "" : ` (${nameOf(place.uri)})`}`, kind: "quickfix", preferred: true, diagnostics: [diagnostic],
        edit: () => implementMissing(request, scanned, name, place),
      });
    }
  }
  if (!request.diagnostics.some((each) => (each.severity ?? 1) === 1)) fixes.push(...await createDefinition(request, scanned));
  return fixes;
};
