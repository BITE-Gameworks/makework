// How the code view tells about C and C++: the signature first, then what goes in and what comes out, then the
// documentation. clangd puts the signature last, and says nothing of the constructor where one is called.
import { blanked, closing, pieces } from "./stubs/scan";

export interface LspSignature {
  label: string;
  documentation?: unknown;
  // A parameter's label is its text, or where that is in the signature's.
  parameters?: { label: string | [number, number]; documentation?: unknown }[];
}

const parametersOf = ({ label, parameters = [] }: LspSignature) => parameters.map((each) => (typeof each.label === "string" ? each.label : label.slice(...each.label)));
const paragraphs = (...parts: string[]) => parts.filter(Boolean).join("\n\n");

// What Doxygen's @param and @return say, for each of the parameters, and the documentation without those. clangd sends
// their backslash form with the backslash escaped.
const tag = /(?:^|\s)(?:\\{1,2}|@)(?:param(?:\\?\[[^\]]*\])?\s+([\w\\]+)|returns?|result)(?=\s|$)([\s\S]*?)(?=\s+(?:\\{1,2}|@)[a-z]|\n\s*\n|\s*$)/g;
function readDocs(docs: string, parameters: string[], returning: boolean) {
  const about = parameters.map(() => "");
  let returned = "";
  const rest = docs.replace(tag, (whole, name: string | undefined, said: string) => {
    const text = said.trim().replace(/\s+/g, " ");
    if (name === undefined) {
      if (!returning) return whole;
      returned = text;
      return "";
    }
    const index = parameters.findIndex((parameter) => parameter.split("=")[0].split(/\W+/).includes(name.replaceAll("\\", "")));
    if (index < 0) return whole;
    about[index] = text;
    return "";
  });
  return { about, returned, rest: rest.replace(/[ \t]*\n(?:[ \t]*\n)+/g, "\n\n").trim() };
}

// `returns`: the type in backticks; null where there is none to speak of (a constructor).
function details(parameters: string[], returns: string | null, docs: string): string {
  const nothing = returns === "`void`";
  const { about, returned, rest } = readDocs(docs, parameters, !!returns && !nothing);
  const list = parameters.map((parameter, index) => `- \`${parameter}\`${about[index] && `: ${about[index]}`}`).join("\n");
  return paragraphs(list && `**Parameters**\n\n${list}`, returns ? `**Returns** ${nothing ? "nothing" : returns}${returned && `: ${returned}`}` : "", rest);
}

const heading = /^### (\S+) (`.*`)[ \t]*$/m;

// clangd's hover, reordered. What it says in another way than expected stays as it is.
export function signatureFirst(markdown: string): string {
  const declaration = /(?:^|\n)---[ \t]*\n(```[\w+-]+\n[\s\S]*?\n```)\s*$/.exec(markdown);
  if (!declaration) return markdown;
  let body = markdown.slice(0, declaration.index).replace(/^---[ \t]*$/gm, "");
  const take = (pattern: RegExp) => {
    const found = pattern.exec(body);
    if (found) body = body.slice(0, found.index) + body.slice(found.index + found[0].length);
    return found;
  };
  const [, kind = "", name = ""] = take(heading) ?? [];
  const returns = take(/^→ (`.*`)[ \t]*$/m)?.[1] ?? null;
  const parameters = [...(take(/^Parameters:[ \t]*\n\s*((?:- .*(?:\n|$))+)/m)?.[1] ?? "").matchAll(/^- `(.*)`[ \t]*$/gm)].map((each) => each[1]);
  const from = take(/^provided by `.*`[ \t]*$/m)?.[0].trim() ?? "";
  const callable = returns !== null || parameters.length > 0 || /function|method|constructor|destructor/.test(kind);
  // The declaration of a function or class says what it is, a variable's or parameter's doesn't.
  const told = !kind || callable || new RegExp(`\\b${kind}\\b`).test(declaration[1]);
  return paragraphs(declaration[1], told ? "" : `${kind} ${name}`, details(parameters, returns, body.trim()), from);
}

// Whether clangd's hover is about a class, or another name for one.
export const isClass = (markdown: string) => /^(class|struct|union|type-alias)$/.test(heading.exec(markdown)?.[1] ?? "");

// The call that follows a class's name, from the text after the name: where its last bracket is, and how many
// arguments it has. Null when the name isn't called.
export function constructorCall(after: string): { close: number; count: number } | null {
  const code = blanked(after);
  let at = code.length - code.trimStart().length;
  if (code[at] === "<") {
    let depth = 0;
    do {
      if (code[at] === "<") depth++;
      else if (code[at] === ">") depth--;
      else if (at >= code.length || code[at] === ";") return null;
      at++;
    } while (depth > 0);
    at += code.slice(at).length - code.slice(at).trimStart().length;
  }
  const close = code[at] === "(" ? closing(code, at) : -1;
  return close < 0 ? null : { close, count: pieces(code, at + 1, close).length };
}

// Fl_Window(const Fl_Window &) and Fl_Window(Fl_Window &&), which every class has.
function copies(signature: LspSignature): boolean {
  const name = /^\w+/.exec(signature.label)?.[0];
  const parameters = parametersOf(signature);
  if (!name || parameters.length !== 1 || signature.label.includes(" -> ")) return false;
  const type = parameters[0].replace(/^const\s+/, "");
  return type.startsWith(name) && /^(?:<.*>)?\s*&&?\s*\w*$/.test(type.slice(name.length));
}

// clangd lists copy and move constructors first, though the others are the ones people look for.
export function usefulSignatures<T extends LspSignature>(signatures: T[]): T[] {
  const own = signatures.filter((signature) => !copies(signature));
  return own.length ? own : signatures;
}

// The constructors a call with `count` arguments can mean; "" when only copying is left.
export function constructorText(signatures: LspSignature[], count: number, docsOf: (documentation: unknown) => string): string {
  const needed = (signature: LspSignature) => parametersOf(signature).filter((parameter) => !parameter.includes("=") && !parameter.includes("...")).length;
  const fitting = signatures.filter((signature) => !copies(signature) && needed(signature) <= count);
  if (!fitting.length) return "";
  const code = `\`\`\`cpp\n${fitting.map((signature) => signature.label).join("\n")}\n\`\`\``;
  return fitting.length > 1 ? code : paragraphs(code, details(parametersOf(fitting[0]), null, docsOf(fitting[0].documentation)));
}

// A signature's documentation for the popup while typing, where the parameter that is being typed has its own.
export function signatureDocs(signature: LspSignature, docs: string): { docs: string; parameters: string[] } {
  const { about, returned, rest } = readDocs(docs, parametersOf(signature), true);
  return { docs: paragraphs(rest, returned && `**Returns** ${returned}`), parameters: about };
}
