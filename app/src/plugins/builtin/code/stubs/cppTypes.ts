// The types a missing function needs, read from clangd's syntax tree (textDocument/ast) around the call: each
// argument's, and what the code around the call does with the result.
import { offsetAt } from "../fixes";
import type { LspRange } from "../lsp";
import { closing, pieces, type Scan, type Style } from "./scan";

export interface AstNode { role: string; kind: string; detail?: string; arcana?: string; range?: LspRange; children?: AstNode[] }
// A type as clang shows it, and what it stands for: 'uint32_t' for 'unsigned int'.
export interface Type { shown: string; plain: string; enumerated?: boolean }
export interface Param { type: Type; name: string }
export interface Signature { params: Param[]; returns: Type | null }

const named = (shown: string): Type => ({ shown, plain: shown });
const int = named("int");
const unknown = /<dependent type>|<overloaded function type>|<bound member|type-parameter|\(unnamed|\(anonymous (?!namespace)/;
const builtin = /^(?:(?:unsigned|signed|long|short|int|char|bool|_Bool|float|double|wchar_t|char8_t|char16_t|char32_t|__int128)\b\s*)+$/;
// Names from inside a library's class, which mean nothing outside it.
const inner = /^(?:\w+_type|(?:const_)?(?:reference|pointer|iterator)|__\w+)$/;

const described = (node: AstNode) => (node.arcana ?? "").replace(/0x[0-9a-f]+/g, "").replace(/<[^<>]*(?::\d+|col:\d+)[^<>]*>/, "");
export function typeOf(node: AstNode | undefined): Type | null {
  const about = node ? described(node) : "";
  // clang shows int for a variable whose type it doesn't know, and calls it invalid.
  if (!about || /\binvalid\b/.test(about)) return null;
  const found = /'([^']*)'(?::'([^']*)')?/.exec(about);
  if (!found || unknown.test(found[1])) return null;
  let shown = found[1].replaceAll("(anonymous namespace)::", "");
  const plain = (found[2] ?? found[1]).replaceAll("(anonymous namespace)::", "");
  if (inner.test(shown.replace(/^const /, ""))) shown = /size_type$/.test(shown) ? "std::size_t" : plain;
  shown = shown.replace(/std::basic_string<char>/g, "std::string").replace(/std::basic_string_view<char>/g, "std::string_view");
  return { shown, plain, enumerated: /\bEnumConstant\b/.test(about) };
}

const holds = (text: string, range: LspRange | undefined, from: number, to: number) => !!range && offsetAt(text, range.start) <= from && offsetAt(text, range.end) >= to;
export function pathTo(text: string, node: AstNode, from: number, to: number): AstNode[] {
  const child = node.children?.find((each) => holds(text, each.range, from, to));
  return child ? [node, ...pathTo(text, child, from, to)] : [node];
}
const find = (node: AstNode, matches: (node: AstNode) => boolean): AstNode | undefined => {
  if (matches(node)) return node;
  for (const child of node.children ?? []) {
    const found = find(child, matches);
    if (found) return found;
  }
  return undefined;
};

// A variable's type as the text declares it, for when clang gave up on it (a header it doesn't have).
const statementWords = /^(?:return|delete|new|else|case|goto|throw|using|typedef|auto|const auto)\b/;
export function declaredType(code: string, name: string): Type | null {
  const declaration = new RegExp(`(?:^|[;{}(,])\\s*((?:(?:const|static|constexpr|struct)\\s+)*[A-Za-z_][\\w:]*(?:<[^;{}()]*>)?(?:\\s*[*&]+\\s*|\\s+))${name}\\s*[=;{(,):]`, "g");
  let type: Type | null = null;
  for (const [, found] of code.matchAll(declaration)) if (!statementWords.test(found.trim())) type = named(found.replace(/\b(static|constexpr)\s+/g, "").trim());
  return type;
}
function literalType(source: string): Type | null {
  if (/^-?(0[xXbB][\da-fA-F']+|\d[\d']*)$/.test(source)) return int;
  if (/^-?\d[\d']*[uU]$/.test(source)) return named("unsigned int");
  if (/^-?(\d[\d']*\.\d*|\.\d+)([eE][+-]?\d+)?$/.test(source)) return named("double");
  if (/^-?(\d[\d']*\.?\d*|\.\d+)[fF]$/.test(source)) return named("float");
  if (/^(true|false)$/.test(source)) return named("bool");
  if (/^".*"$/s.test(source)) return named("const char *");
  if (/^'.*'$/s.test(source)) return named("char");
  return null;
}

const casts = ["ImplicitCast", "Paren", "ExprWithCleanups", "MaterializeTemporary", "CXXBindTemporary", "Constant", "FullExpr"];
function argumentType(node: AstNode | undefined, source: string, scanned: Scan, enums: Set<string>): Type {
  let at = node;
  while (at && casts.includes(at.kind) && at.children?.length) at = at.children[at.children.length - 1];
  if (at?.kind === "StringLiteral" || /^".*"$/s.test(source)) return named(source.startsWith("L") ? "const wchar_t *" : "const char *");
  const lambda = at && (at.kind === "Lambda" ? at : /^\(lambda/.test(typeOf(at)?.shown ?? "") ? null : undefined);
  if (lambda) {
    const params = (lambda.children ?? []).filter((child) => child.kind === "ParmVar").map((child) => typeOf(child)?.shown ?? "int");
    const result = typeOf(find(lambda, (each) => each.kind === "Return" && !!each.children?.length)?.children?.[0])?.shown ?? "void";
    return named(`std::function<${result}(${params.join(", ")})>`);
  }
  const type = (lambda === null ? null : typeOf(at)) ?? literalType(source) ?? (/^&?\s*[A-Za-z_]\w*$/.test(source) ? pointed(declaredType(scanned.code, source.replace(/^&\s*/, "")), source.startsWith("&")) : null) ?? int;
  return enums.has(type.shown) ? { ...type, enumerated: true } : type;
}
const pointed = (type: Type | null, address: boolean): Type | null => (type && address ? named(`${valueType(type).shown} *`) : type);

// A type without what only its variable has: const, a reference, an array's size.
export function valueType(type: Type): Type {
  const strip = (text: string) => {
    let result = text.trim().replace(/\s*&&?$/, "").replace(/\*\s*(?:const|volatile)$/, "*");
    const array = /^(.*?)\s*\[[^\]]*\]$/.exec(result);
    if (array) result = `${array[1]} *`;
    return /[*(]/.test(result) ? result : result.replace(/^(?:const|volatile)\s+/, "").replace(/\s+const$/, "");
  };
  return { ...type, shown: strip(type.shown), plain: strip(type.plain) };
}

// "int *" and "x" as the file writes them: int *x, or int* x.
export const declared = (type: string, name: string, style: Style) => {
  const pointer = /^(.*?)\s*([*&]+)$/.exec(type);
  if (!pointer) return `${type}${name ? ` ${name}` : ""}`;
  return style.left ? `${pointer[1]}${pointer[2]}${name ? ` ${name}` : ""}` : `${pointer[1]} ${pointer[2]}${name}`;
};
export function parameter({ type, name }: Param, c: boolean, style: Style): string {
  const value = valueType(type);
  if (/nullptr_t$/.test(value.shown)) return declared("void *", name, style);
  if (/\(\*+\)/.test(value.shown)) return value.shown.replace(/\((\*+)\)/, `($1${name})`);
  const called = /^([^(]*?)\s*(\(.*\))$/.exec(value.shown);
  if (called && !value.shown.includes("<")) return `${called[1]} (*${name})${called[2]}`;
  if (c || value.enumerated || builtin.test(value.plain) || /\*$/.test(value.shown)) return declared(value.shown, name, style);
  return declared(`const ${value.shown.replace(/^const /, "")} &`, name, style);
}

const reserved = new Set(("alignas alignof and asm auto bool break case catch char class const constexpr continue decltype default delete do double else enum "
  + "explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not nullptr operator or private protected public "
  + "register return short signed sizeof static struct switch template this throw true try typedef typeid typename union unsigned using virtual void "
  + "volatile while xor").split(" "));
// Parameters named after what is passed: `width`, `box.width` and `m_width` all give width.
export function parameterNames(sources: string[], types: string[]): string[] {
  const taken = new Set(types);
  return sources.map((source, index) => {
    const found = /^[&*]*\s*([A-Za-z_]\w*)$/.exec(source)?.[1] ?? /(?:\.|->)([A-Za-z_]\w*)(?:\(\s*\))?$/.exec(source)?.[1] ?? "";
    const trimmed = found.replace(/^(?:m_|s_|g_|_+)(?=\w)/, "").replace(/_+$/, "");
    const name = trimmed && !reserved.has(trimmed) && !/^\d/.test(trimmed) && !taken.has(trimmed) && !/^[A-Z][A-Z0-9_]+$/.test(trimmed) ? trimmed : `arg${index + 1}`;
    taken.add(name);
    return name;
  });
}

const same = (a: LspRange | undefined, b: LspRange | undefined) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
const comparisons = /^(==|!=|<|>|<=|>=|<=>|\+|-|\*|\/|%|&|\||\^|<<|>>)$/;

// What the code around a call does with its result; null when it doesn't use it.
function resultType(scanned: Scan, path: AstNode[], call: AstNode, close: number): Type | null {
  const { text, code } = scanned;
  const at = path.indexOf(call);
  let parentAt = at - 1;
  while (parentAt > 0 && (casts.includes(path[parentAt].kind) || same(path[parentAt].range, call.range))) parentAt--;
  const parent = path[parentAt];
  if (!parent) return null;
  const child = path[parentAt + 1];
  const others = (parent.children ?? []).filter((each) => each !== child && each.role === "expression");
  const other = () => {
    const type = typeOf(others[0]) ?? (/^[A-Za-z_]\w*$/.test(sourceOf(text, others[0])) ? declaredType(code, sourceOf(text, others[0])) : null);
    return type ? valueType(type) : int;
  };
  const next = code.slice(close + 1).trimStart()[0];
  const bool = named("bool");
  switch (parent.kind) {
    case "Var": case "Field": case "ParmVar": {
      const type = typeOf(parent) ?? declaredType(code, parent.detail ?? "");
      return type && !/\bauto\b/.test(type.shown) ? valueType(type) : int;
    }
    case "Compound": case "Case": case "Default": case "Label": return null;
    case "If": case "While": case "Do": return next === ")" ? bool : null;
    case "For": return next === ";" && !/\(\s*$/.test(code.slice(0, offsetAt(text, call.range!.start))) ? bool : null;
    case "Return": return returnedBy(scanned, path.slice(0, parentAt));
    case "UnaryOperator": return parent.detail === "!" ? bool : parent.detail === "*" ? named("int *") : int;
    case "BinaryOperator": case "CompoundAssignOperator":
      if (parent.detail === "&&" || parent.detail === "||") return bool;
      if (parent.detail === ",") return null;
      return parent.detail === "=" || comparisons.test(parent.detail ?? "") || parent.kind !== "BinaryOperator" ? other() : int;
    case "ConditionalOperator":
      if (parent.children?.[0] === child) return bool;
      return (parent.range && resultType(scanned, path, parent, offsetAt(text, parent.range.end) - 1)) ?? int;
    case "InitList": {
      const type = typeOf(path[parentAt - 1])?.shown ?? "";
      return /\]$/.test(type) ? valueType(named(type.replace(/\s*\[[^[\]]*\]$/, ""))) : int;
    }
    case "CStyleCast": case "CXXStaticCast": case "CXXFunctionalCast": case "CXXReinterpretCast": return valueType(typeOf(parent) ?? int);
    case "Call": case "CXXMemberCall": case "Recovery": {
      // An argument of another call: what that one takes there.
      const callee = typeOf(find(parent.children?.[0] ?? parent, (each) => /^(DeclRef|Member)$/.test(each.kind) && /\(/.test(typeOf(each)?.shown ?? "")))?.shown;
      const open = callee ? callee.indexOf("(") : -1;
      const index = (parent.children ?? []).indexOf(child) - 1;
      const piece = callee && index >= 0 ? pieces(callee, open + 1, closing(callee, open), true)[index] : undefined;
      if (piece) return valueType(named(callee!.slice(piece.start, piece.end)));
      return declaredParameter(code, /= '(\w+)'/.exec(parent.children?.[0]?.arcana ?? "")?.[1], index) ?? int;
    }
    default: return int;
  }
}
// What a function of the file takes in a place, from its text: clang keeps no types of a call it couldn't resolve.
function declaredParameter(code: string, name: string | undefined, index: number): Type | null {
  if (!name || index < 0) return null;
  const head = new RegExp(`(?:^|[;{}])\\s*[A-Za-z_][^;{}()=]*[\\s*&]${name}\\s*\\(([^;{}]*)\\)\\s*(?:const\\s*)?[;{]`).exec(code);
  const piece = head && pieces(head[1], 0, head[1].length, true)[index];
  if (!piece) return null;
  const type = head[1].slice(piece.start, piece.end).replace(/\s*=.*$/s, "").replace(/([\s*&])[A-Za-z_]\w*$/, "$1").trim();
  return type ? valueType(named(type)) : null;
}
const sourceOf = (text: string, node: AstNode | undefined) => (node?.range ? text.slice(offsetAt(text, node.range.start), offsetAt(text, node.range.end)) : "");
function returnedBy({ text }: Scan, path: AstNode[]): Type | null {
  const inside = path.filter((node) => node.role === "declaration" || node.kind === "Lambda").pop();
  if (!inside || inside.kind === "Lambda") return int;
  const type = typeOf(inside)?.shown;
  if (type?.includes("(")) return type.startsWith("void ") ? null : valueType(named(type.slice(0, type.indexOf("(")).trim()));
  // clang gave up on the function's type: as its text says.
  const head = sourceOf(text, inside);
  const name = head.slice(0, head.indexOf("(")).replace(/(?:\w+::)*~?\w+\s*$/, "").replace(/\b(static|inline|virtual|constexpr)\s+/g, "").trim();
  return name && name !== "void" ? valueType(named(name)) : name ? null : int;
}

// The signature a call asks for. `name` and `open` are where the called name and its ( are; `tree` is the syntax tree
// of the function around it, null when clangd gave none.
export function signatureOf(scanned: Scan, tree: AstNode | null, name: number, open: number): Signature & { call: AstNode | null; path: AstNode[] } {
  const { text, code } = scanned;
  const close = closing(code, open);
  const spans = pieces(code, open + 1, close);
  const sources = spans.map((span) => text.slice(span.start, span.end));
  const path = tree ? pathTo(text, tree, name, close + 1) : [];
  const call = [...path].reverse().find((node) => /Call$|^Recovery$/.test(node.kind) && node.range && offsetAt(text, node.range.end) === close + 1) ?? null;
  const enums = new Set<string>();
  const collect = (node: AstNode) => {
    if (node.kind === "Enum" && node.role === "type") enums.add(typeOf(node)?.shown ?? "");
    node.children?.forEach(collect);
  };
  if (tree) collect(tree);
  const types = spans.map((span, index) => {
    const node = call?.children?.find((child) => child.role === "expression" && child.range && offsetAt(text, child.range.start) === span.start && offsetAt(text, child.range.end) <= span.end + 1);
    return argumentType(node, sources[index], scanned, enums);
  });
  const names = parameterNames(sources, types.map((type) => type.shown));
  return {
    params: types.map((type, index) => ({ type, name: names[index] })), call, path,
    returns: call ? resultType(scanned, path, call, close) : resultAsWritten(code, name),
  };
}
// The same from the text before the call, where clang left it out of its tree.
function resultAsWritten(code: string, name: number): Type | null {
  const from = Math.max(...[";", "{", "}"].map((end) => code.lastIndexOf(end, name - 1))) + 1;
  const before = code.slice(from, name).replace(/(?:[\w\])]+\s*(?:::|\.|->)\s*)+$/, "").trim();
  if (before === "" || /^(else|do)$/.test(before) || /^(if|for|while)\b.*\)$/s.test(before)) return null;
  if (/!$|^(if|while)\s*\($|(&&|\|\|)$/.test(before)) return named("bool");
  const variable = /([A-Za-z_]\w*)\s*=$/.exec(before);
  const type = variable && declaredType(code.slice(0, name), variable[1]);
  return type ? valueType(type) : int;
}
