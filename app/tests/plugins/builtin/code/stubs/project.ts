// A project of a few files for the rules in stubs/, with a language server that answers what a test tells it to.
import type { CodeFix, FixRequest, FixSource } from "../../../../../src/plugins/builtin/code/fixes";
import { edited, offsetAt, positionAt, touches } from "../../../../../src/plugins/builtin/code/fixes";
import type { LspDiagnostic, LspRange } from "../../../../../src/plugins/builtin/code/lsp";

export const uriOf = (name: string) => `file:///run/${name}`;
const nameOf = (uri: string) => uri.slice(uriOf("").length);

export const rangeOf = (text: string, find: string, inside = find): LspRange => {
  const from = text.indexOf(find);
  if (from < 0) throw new Error(`"${find}" isn't in the text.`);
  const start = from + find.indexOf(inside);
  return { start: positionAt(text, start), end: positionAt(text, start + inside.length) };
};

export interface Asked { method: string; uri: string; text: string; params: any }
export function project(files: Record<string, string>, open: string, options: { language: string; answer?(asked: Asked): unknown; indent?: string }) {
  const text = files[open];
  const at = (find: string, inside = find) => ({ uri: uriOf(open), range: rangeOf(text, find, inside) });
  // An error at `inside` of the open file's `find`.
  const error = (message: string, find: string, inside = find, extra: Partial<LspDiagnostic> = {}): LspDiagnostic => ({ range: at(find, inside).range, message, severity: 1, ...extra });
  const place = (name: string, find: string, inside = find) => ({ uri: uriOf(name), range: rangeOf(files[name], find, inside) });
  async function fixes(source: FixSource, errors: LspDiagnostic[], range: LspRange = errors[0].range): Promise<CodeFix[]> {
    const request: FixRequest = {
      uri: uriOf(open), language: options.language, text, range, diagnostics: errors.filter((each) => touches(each.range, range)), all: errors, indent: options.indent ?? "  ",
      server: {
        fixes: true, triggers: [], signatureTriggers: null, semanticLegend: null, running: () => true, command: async () => [], borrow: async (_uri, _text, ask) => ask(),
        request: async <T>(method: string, params: any) => {
          const uri: string = params.textDocument?.uri ?? params.uri ?? "";
          return (options.answer?.({ method, uri: nameOf(uri), text: files[nameOf(uri)] ?? "", params }) ?? null) as T;
        },
      },
      read: async (uri) => files[nameOf(uri)] ?? null,
    };
    return source(request);
  }
  // The files as a fix leaves them, only those it changes.
  async function after(fix: CodeFix | undefined): Promise<Record<string, string>> {
    if (!fix) throw new Error("There is no such fix.");
    return Object.fromEntries((await fix.edit() ?? []).map(({ uri, edits, base }) => {
      if (base !== undefined && base !== files[nameOf(uri)]) throw new Error(`${uri} was made for another text.`);
      return [nameOf(uri), edited(files[nameOf(uri)], edits)];
    }));
  }
  return { text, at, error, place, fixes, after, offsetOf: (position: LspRange["start"]) => offsetAt(text, position) };
}
