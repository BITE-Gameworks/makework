// Quick fixes: what an error's light bulb, Ctrl+. and the Problems panel offer. Fixes come from a list of sources (the
// file's language server, TypeScript, and the rules in stubs/ that write missing code), each asked for the errors at a
// place. The edit itself is made when a fix is picked.
import type { LanguageServer } from "./editor";
import type { LspCommand, LspDiagnostic, LspPosition, LspRange, LspTextEdit, LspWorkspaceEdit } from "./lsp";

export interface FileEdits {
  uri: string;
  edits: LspTextEdit[];
  // The text the edits were made for; without it, the file as the run folder has it.
  base?: string;
}

export interface CodeFix {
  title: string;
  // As VS Code groups them: "quickfix" for what repairs an error, "refactor..." for the rest.
  kind: string;
  // The likely one, shown first.
  preferred?: boolean;
  // The errors it repairs.
  diagnostics: LspDiagnostic[];
  // Null when it can't be made after all.
  edit(): Promise<FileEdits[] | null>;
}

export interface FixRequest {
  uri: string;
  language: string;
  text: string;
  // The caret or selection, and the errors that touch it.
  range: LspRange;
  diagnostics: LspDiagnostic[];
  // Every error of the file.
  all: LspDiagnostic[];
  server: LanguageServer | undefined;
  // How the file is indented, for new code.
  indent: string;
  // Another file of the channel, as the servers read it; null for one outside the channel.
  read(uri: string): Promise<string | null>;
}
export type FixSource = (request: FixRequest) => Promise<CodeFix[]>;

export const touches = (a: LspRange, b: LspRange) => !before(a.end, b.start) && !before(b.end, a.start);
const before = (a: LspPosition, b: LspPosition) => a.line < b.line || (a.line === b.line && a.character < b.character);

export function offsetAt(text: string, at: LspPosition): number {
  let start = 0;
  for (let line = 0; line < at.line; line++) {
    const next = text.indexOf("\n", start);
    if (next < 0) return text.length;
    start = next + 1;
  }
  return Math.min(text.length, start + at.character);
}
export function positionAt(text: string, offset: number): LspPosition {
  const lines = text.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}
export const insertAt = (text: string, offset: number, newText: string): LspTextEdit => {
  const at = positionAt(text, offset);
  return { range: { start: at, end: at }, newText };
};

// The changes edits make to a text, last first, so each leaves the places of the others alone. New lines end as the
// text's own do.
export function changesOf(text: string, edits: LspTextEdit[]): { start: number; remove: number; insert: string }[] {
  const lineEnd = text.includes("\r\n") ? "\r\n" : "\n";
  return edits.map((edit, order) => {
    const start = offsetAt(text, edit.range.start);
    return { start, remove: offsetAt(text, edit.range.end) - start, insert: edit.newText.replace(/\r\n|\r|\n/g, lineEnd), order };
  }).sort((a, b) => b.start - a.start || b.order - a.order).map(({ start, remove, insert }) => ({ start, remove, insert }));
}
export const edited = (text: string, edits: LspTextEdit[]) =>
  changesOf(text, edits).reduce((result, change) => result.slice(0, change.start) + change.insert + result.slice(change.start + change.remove), text);

// Where to go on writing in code a fix added: at what stands for the missing body. Null when it added none.
const unwritten = /\/\/ TODO: implement|throw new Error\(|raise NotImplementedError|todo!\(\)|throw new (System\.)?NotImplementedException|throw new UnsupportedOperationException|panic\("unimplemented"\)/;
export function bodyIn(newText: string): number | null {
  const at = newText.search(unwritten);
  return at < 0 ? null : at;
}

export function fileEditsOf(edit: LspWorkspaceEdit): FileEdits[] {
  const files = new Map<string, FileEdits>();
  const add = (uri: string, edits: LspTextEdit[]) => {
    const known = files.get(uri);
    if (known) known.edits.push(...edits);
    else files.set(uri, { uri, edits: [...edits] });
  };
  for (const change of edit.documentChanges ?? []) if (change?.textDocument?.uri && Array.isArray(change.edits)) add(change.textDocument.uri, change.edits);
  if (!edit.documentChanges) for (const [uri, edits] of Object.entries(edit.changes ?? {})) add(uri, edits);
  return [...files.values()].filter((file) => file.edits.length);
}

// --- The file's language server

interface LspCodeAction {
  title: string;
  kind?: string;
  isPreferred?: boolean;
  disabled?: unknown;
  diagnostics?: LspDiagnostic[];
  edit?: LspWorkspaceEdit;
  command?: LspCommand | string;
  arguments?: unknown[];
  data?: unknown;
}

// rust-analyzer gives its "Generate function" an empty kind; on an error it is the fix. The C# server names no kinds at
// all, so what isn't called a refactoring counts there.
const generates = /^Generate `?\S+`? (function|method|constant|field|variant|enum variant|associated \w+)$/i;
const refactors = /^(Extract|Inline|Introduce|Convert|Move|Invert|Wrap|Unwrap|Encapsulate|Change signature|Pull|Rename|Sync|Split|Merge|Use|Add null check|Add 'Debugger)\b/i;
const isFix = ({ kind, title, command }: LspCodeAction, onError: boolean) =>
  /^quickfix(\.|$)/.test(kind ?? "") || (onError && !kind && (generates.test(title) || typeof command === "string" || (kind === undefined && !refactors.test(title))));

// clangd's stubs hold a static_assert that stops the build; ours compile (stubs/cpp.ts).
const clangdStub = /^([ \t]*)([^\n{}]*?)([\w~]+|operator[^\n(]+)(\([^\n]*\{)\n([ \t]*)\/\/ TODO: Implement this pure virtual method\.\n[ \t]*static_assert\(false, [^\n]*\);\n/gm;
export const tidyStubs = (newText: string) => newText.replace(clangdStub, (_all, indent: string, type: string, name: string, rest: string, inner: string) => {
  const returned = type.trim();
  const value = returned === "" || /(^|\s)void$/.test(returned) || /&\s*$/.test(returned) ? "" : `${inner}return {};\n`;
  return `${indent}${type}${name}${rest}\n${inner}// TODO: implement\n${value}`;
});
const tidied = (files: FileEdits[]) => files.map((file) => ({ ...file, edits: file.edits.map((edit) => ({ ...edit, newText: tidyStubs(edit.newText) })) }));

async function editOf(server: LanguageServer, action: LspCodeAction): Promise<FileEdits[] | null> {
  // A bare command (older servers) stands where the fix would be.
  if (typeof action.command === "string") return commanded(server, { command: action.command, arguments: action.arguments });
  let edit = action.edit;
  let command = action.command;
  if (!edit && action.data !== undefined) {
    const resolved = await server.request<LspCodeAction | null>("codeAction/resolve", action);
    edit = resolved?.edit;
    if (resolved?.command && typeof resolved.command !== "string") command = resolved.command;
  }
  if (edit) return fileEditsOf(edit);
  return command ? commanded(server, command) : null;
}
async function commanded(server: LanguageServer, command: LspCommand): Promise<FileEdits[] | null> {
  // The Java server hands its edit over as a command the editor runs.
  const edits = command.command === "java.apply.workspaceEdit" ? [command.arguments?.[0] as LspWorkspaceEdit] : await server.command(command);
  const files = edits.flatMap((edit) => (edit ? fileEditsOf(edit) : []));
  return files.length ? files : null;
}

// The C# server lists names that merely look alike before the fixes that write what is missing.
const guess = ({ title }: LspCodeAction) => /^Fix typo\b/.test(title);

// With nothing selected, servers are asked about the whole error at the caret: at a bare caret the C# server also lists
// what the class around it could have.
function askedRange(range: LspRange, diagnostics: LspDiagnostic[]): LspRange {
  if (before(range.start, range.end)) return range;
  const errors = diagnostics.map((each) => each.range).filter(({ start, end }) => start.line === end.line);
  return errors.sort((a, b) => a.end.character - a.start.character - (b.end.character - b.start.character))[0] ?? range;
}

export const serverFixes: FixSource = async ({ uri, range, diagnostics, server }) => {
  if (!server?.fixes) return [];
  const actions = await server.request<LspCodeAction[] | null>("textDocument/codeAction", { textDocument: { uri }, range: askedRange(range, diagnostics), context: { diagnostics, triggerKind: 1 } });
  const onError = diagnostics.length > 0;
  return (actions ?? []).filter((action) => action?.title && !action.disabled && isFix(action, onError)).sort((a, b) => Number(guess(a)) - Number(guess(b))).map((action): CodeFix => ({
    title: action.title, kind: "quickfix", preferred: action.isPreferred === true,
    diagnostics: action.diagnostics?.length ? action.diagnostics : diagnostics,
    edit: async () => {
      const files = await editOf(server, action);
      return files && tidied(files);
    },
  }));
};
