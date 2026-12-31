// Code colored as VS Code colors it: VS Code's own TextMate grammars (through Shiki) and its Dark+ and Light+ themes,
// with each of their colors replaced by the MakeWork theme's color for that role (`--mw-syntax-*`, whose defaults are
// those same VS Code colors). Loaded with the editor (editor.ts), never before a code view opens.
import type { LanguageRegistration, ThemeRegistration, ThemeRegistrationRaw } from "shiki/core";
import type { SyntaxKey } from "../../../theme/schema";
import type { SemanticLegend } from "./lsp";

// What colors code: the theme's syntax colors, and its text, muted text and danger colors for the rest.
export type SyntaxColors = Record<SyntaxKey, string> & { text: string; muted: string; danger: string };
type Role = keyof SyntaxColors;

// The role of every color Dark+ and Light+ use. Dark+ tells attribute and property names (#9cdcfe) from variables
// (#9CDCFE) only by the case of the same color.
const darkRoles: Record<string, Role> = {
  "#D4D4D4": "text", "#d4d4d4": "text", "#C8C8C8": "text", "#808080": "muted", "#f44747": "danger",
  "#6A9955": "syntaxComment", "#ce9178": "syntaxString", "#CE9178": "syntaxString", "#b5cea8": "syntaxNumber",
  "#569cd6": "syntaxKeyword", "#000080": "syntaxKeyword", "#6796e6": "syntaxKeyword", "#C586C0": "syntaxControl",
  "#DCDCAA": "syntaxFunction", "#4EC9B0": "syntaxType", "#9CDCFE": "syntaxVariable", "#4FC1FF": "syntaxConstant",
  "#d16969": "syntaxRegexp", "#646695": "syntaxRegexp", "#d7ba7d": "syntaxEscape", "#9cdcfe": "syntaxAttribute",
};
const lightRoles: Record<string, Role> = {
  "#000000": "text", "#000000ff": "text", "#cd3131": "danger",
  "#008000": "syntaxComment", "#a31515": "syntaxString", "#098658": "syntaxNumber", "#0000ff": "syntaxKeyword",
  "#000080": "syntaxKeyword", "#AF00DB": "syntaxControl", "#795E26": "syntaxFunction", "#267f99": "syntaxType",
  "#001080": "syntaxVariable", "#0070C1": "syntaxConstant", "#0451a5": "syntaxConstant", "#811f3f": "syntaxRegexp",
  "#d16969": "syntaxRegexp", "#EE0000": "syntaxEscape", "#800000": "syntaxTag", "#e50000": "syntaxAttribute",
};

// Colors in `base` without a role; empty for the themes Shiki ships now (a test checks it on updates).
export const unknownColors = (base: ThemeRegistrationRaw) => {
  const roles = base.type === "light" ? lightRoles : darkRoles;
  return [...new Set(rulesOf(base).map((rule) => rule.settings?.foreground).filter((color): color is string => !!color && !roles[color]))];
};
const rulesOf = (base: ThemeRegistrationRaw) => (base.tokenColors ?? base.settings ?? []) as NonNullable<ThemeRegistrationRaw["tokenColors"]>;

// Dark+ or Light+ in the MakeWork theme's colors. `editor` holds the editor's own colors (background, selection).
export function syntaxTheme(base: ThemeRegistrationRaw, colors: SyntaxColors, editor: Record<string, string>, name = "makework"): ThemeRegistration {
  const roles = base.type === "light" ? lightRoles : darkRoles;
  const recolor = (color: string | undefined) => (color && roles[color] ? colors[roles[color]] : color);
  return {
    name, type: base.type === "light" ? "light" : "dark", colors: { ...editor, "editor.foreground": colors.text },
    tokenColors: [
      ...rulesOf(base).map((rule) => ({ ...rule, settings: { ...rule.settings, foreground: recolor(rule.settings?.foreground) } })),
      // Dark+ colors tags like keywords; here they have a color of their own (more specific rules, CSS's, still win).
      { scope: "entity.name.tag", settings: { foreground: colors.syntaxTag } },
    ],
  };
}

// Monaco names the tokens the bridge gives it after the color they have in Shiki's color map and their font style
// (`mw4`, `mw4.bold.italic`); these rules give each name its color. TextMate font style bits: 1 italic, 2 bold,
// 4 underline, 8 strikethrough.
const styleNames = ["italic", "bold", "underline", "strikethrough"];
const ruleStyles = [0, 1, 2, 4, 8, 3];
const styleOf = (bits: number) => (bits > 0 ? ["bold", "italic", "underline", "strikethrough"].filter((name) => bits & (1 << styleNames.indexOf(name))) : []);
export const tokenName = (colorIndex: number, fontStyle: number) => [`mw${colorIndex}`, ...styleOf(fontStyle)].join(".");

// Monaco takes RRGGBB or RRGGBBAA without the #.
export function monacoColor(color: string): string {
  let hex = color.replace("#", "").toLowerCase();
  if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
  return hex.length === 8 && hex.endsWith("ff") ? hex.slice(0, 6) : hex;
}

export function colorMapRules(colorMap: readonly string[]) {
  return colorMap.flatMap((color, index) => (color ? ruleStyles.map((bits) => ({
    token: tokenName(index, bits), foreground: monacoColor(color), fontStyle: styleOf(bits).join(" "),
  })) : []));
}

// Tokens from Monaco's own grammars (where none of VS Code's loaded) and from language servers' semantic tokens, by
// VS Code's mapping of semantic token types to TextMate scopes and Dark+'s semantic token colors.
const tokenRoles: [string, Role][] = [
  ["comment", "syntaxComment"], ["string", "syntaxString"], ["stringLiteral", "syntaxString"], ["attribute.value", "syntaxString"],
  ["string.escape", "syntaxEscape"], ["number", "syntaxNumber"], ["numberLiteral", "syntaxNumber"], ["regexp", "syntaxRegexp"],
  ["keyword", "syntaxKeyword"], ["modifier", "syntaxKeyword"], ["metatag", "syntaxKeyword"],
  ["keyword.flow", "syntaxControl"], ["newOperator", "syntaxControl"], ["string.key.json", "syntaxAttribute"],
  ["type", "syntaxType"], ["type.identifier", "syntaxType"], ["class", "syntaxType"], ["struct", "syntaxType"], ["interface", "syntaxType"], ["enum", "syntaxType"],
  ["typeParameter", "syntaxType"], ["namespace", "syntaxType"],
  ["function", "syntaxFunction"], ["method", "syntaxFunction"], ["decorator", "syntaxFunction"], ["macro", "syntaxFunction"],
  ["customLiteral", "syntaxFunction"],
  ["variable", "syntaxVariable"], ["parameter", "syntaxVariable"], ["property", "syntaxVariable"], ["event", "syntaxVariable"],
  ["variable.readonly", "syntaxConstant"], ["property.readonly", "syntaxConstant"], ["enumMember", "syntaxConstant"], ["constant", "syntaxConstant"],
  ["tag", "syntaxTag"], ["attribute.name", "syntaxAttribute"], ["delimiter", "text"], ["operator", "text"], ["label", "text"], ["invalid", "danger"],
];
export const roleRules = (colors: SyntaxColors) => tokenRoles.map(([token, role]) => ({ token, foreground: monacoColor(colors[role]) }));

// Monaco colors a semantic token whose type has no theme rule in plain text, where VS Code keeps the grammar's
// color. So the editor gets only these kinds, all with rules above: the names that grammars can't tell apart
// (a class from a variable, a parameter from a property). Keywords, strings and the rest keep the grammar's colors.
export const semanticKinds = [
  "namespace", "type", "class", "enum", "interface", "struct", "typeParameter", "parameter", "variable", "property",
  "enumMember", "event", "function", "method", "macro", "decorator", "variable.readonly", "property.readonly",
];
// Servers' own names for some of those kinds.
const kindAliases: Record<string, string> = {
  typeAlias: "type", union: "type", concept: "type", record: "class", selfParameter: "parameter", clsParameter: "parameter",
};

// A server's semantic tokens (LSP's relative encoding: line delta, start delta, length, type, modifier bits) as
// tokens of `semanticKinds`, without the ones of other kinds.
export function semanticTokensFor(data: ArrayLike<number>, legend: SemanticLegend): Uint32Array {
  const readonly = legend.tokenModifiers.indexOf("readonly");
  const kinds = legend.tokenTypes.map((type) => {
    const kind = kindAliases[type] ?? type;
    const plain = semanticKinds.indexOf(kind);
    return { plain, readonly: plain < 0 ? -1 : Math.max(semanticKinds.indexOf(`${kind}.readonly`), plain) };
  });
  const out: number[] = [];
  let line = 0, start = 0, lastLine = 0, lastStart = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    line += data[i];
    start = data[i] === 0 ? start + data[i + 1] : data[i + 1];
    const kind = kinds[data[i + 3]];
    if (!kind || kind.plain < 0) continue;
    const isReadonly = readonly >= 0 && (data[i + 4] & (1 << readonly)) !== 0;
    out.push(line - lastLine, line === lastLine ? start - lastStart : start, data[i + 2], isReadonly ? kind.readonly : kind.plain, 0);
    lastLine = line;
    lastStart = start;
  }
  return Uint32Array.from(out);
}

// The editor's bracket pair colors, as VS Code colors brackets by depth.
export const bracketColors = (colors: SyntaxColors) => ({
  "editorBracketHighlight.foreground1": colors.syntaxBracket1, "editorBracketHighlight.foreground2": colors.syntaxBracket2,
  "editorBracketHighlight.foreground3": colors.syntaxBracket3, "editorBracketHighlight.unexpectedBracket.foreground": colors.danger,
});

// VS Code's grammar for each language the editor offers. TypeScript and JavaScript use the TSX and JSX grammars, so
// markup in .tsx and .jsx files is colored too (the language id stays, for Monaco's TypeScript worker).
export const grammars: Record<string, () => Promise<{ default: LanguageRegistration[] }>> = {
  typescript: () => import("shiki/langs/tsx.mjs"), javascript: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"), css: () => import("shiki/langs/css.mjs"), html: () => import("shiki/langs/html.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"), python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"), go: () => import("shiki/langs/go.mjs"), java: () => import("shiki/langs/java.mjs"),
  c: () => import("shiki/langs/c.mjs"), cpp: () => import("shiki/langs/cpp.mjs"), csharp: () => import("shiki/langs/csharp.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"), shell: () => import("shiki/langs/shellscript.mjs"), sql: () => import("shiki/langs/sql.mjs"),
  xml: () => import("shiki/langs/xml.mjs"), gdscript: () => import("shiki/langs/gdscript.mjs"),
  gdshader: () => import("shiki/langs/gdshader.mjs"), gdresource: () => import("shiki/langs/gdresource.mjs"),
};
