// AI suggestions in the code editor: the text to insert at the caret, from the model picked in the code plugin's
// settings, else the Code role's (core/ai), and how asking for them goes, for the status bar. The channel's documentation
// (docsPassages.ts) goes along (suggestionRequest.ts).
import { createSignal } from "solid-js";
import { detailedMessage } from "../../../api/client";
import { aiComplete, aiContextSize, aiLoading, aiReadAhead, roleChoiceKey, type AiTarget, type ReadAhead, type ReadAheadOptions } from "../../../core/ai";
import { isTooLong, type LlmReply } from "../../../core/llm";
import { documentation, fitting, type Passage } from "./docsPassages";
import { codeSetting } from "./settings";
import { answerTokens, besidesDocs, caretMark, mostBefore, mostBelow, suggestionRequest, type CaretText } from "./suggestionRequest";

// Token counts are estimates, so a part of the room stays free.
const usedRoom = 0.85;
const roomKeptMs = 30_000;
const rooms = new Map<string, { at: number; room: Promise<number | null> }>();

// About how many tokens of documentation fit into the context of the model that suggests, beside the code; null when its
// server doesn't say.
export function docsRoom(workspaceId: string): Promise<number | null> {
  const key = suggestionChoice(workspaceId);
  const known = rooms.get(key);
  if (known && Date.now() - known.at < roomKeptMs) return known.room;
  const room = aiContextSize(suggestionTarget(workspaceId)).then((size) => (size === null ? null : Math.max(0, Math.floor((size - besidesDocs) * usedRoom))), () => null);
  rooms.set(key, { at: Date.now(), room });
  // The source may only be away.
  void room.then((found) => found === null && rooms.delete(key));
  return room;
}

// The passages to send, and the tokens they may take: null for as many as the model has room for. `found`: the AI found them
// for the line at the caret.
export interface SuggestionDocs { passages: readonly Passage[]; limit: number | null; found?: boolean }
const noDocs = (): SuggestionDocs => ({ passages: [], limit: null });

export const pickedModel = () => String(codeSetting("ai.model") ?? "").trim();
export const pickedPlace = () => String(codeSetting("ai.place") ?? "") || undefined;
export const suggestionTarget = (workspaceId: string): AiTarget => ({ workspaceId, model: pickedModel(), place: pickedPlace(), role: "code" });
// Changes when another model may answer.
export const suggestionChoice = (workspaceId: string): string => JSON.stringify([suggestionTarget(workspaceId), roleChoiceKey("code", workspaceId)]);

// Tells when a model has something new to read. `picked`: what the person here chose, model and limit included. `text`: what
// is in it, which others may be writing.
export interface DocsKey { picked: string; text: string }
export function docsKey(workspaceId: string, { passages, limit, found }: SuggestionDocs): DocsKey | null {
  const there = passages.filter(({ missing }) => !missing);
  return there.length ? {
    picked: JSON.stringify([suggestionChoice(workspaceId), limit, found, there.map(({ key }) => key)]),
    text: JSON.stringify(there.map(({ from, text }) => [from, text])),
  } : null;
}
export const sameDocs = (a: DocsKey | null, b: DocsKey | null): boolean => a?.picked === b?.picked && a?.text === b?.text;

const operatorAtEnd = /(?:<<|>>|::|->|=>|&&|\|\||[=!<>+\-*/%]=|\/\/)$/;
// Words that something always follows after a space.
const spacedWord = /(?:^|\W)(?:return|else|case|throw|await|yield|typeof|import)$/;
// What may well come twice in a row: `0, 0, 1`, `x * x`, `((a, b) => …)`.
const mayRepeat = /^(?:["'`]?[\w.]+["'`]?\s*[-+*/,]|[^a-z]+)$/i;

// Where `reply` starts to say something new: models often begin with the line so far, or with the end of it.
function repeated(reply: string, line: string): number {
  const text = line.trimEnd(), spaced = text !== line, inWord = !spaced && /\w$/.test(text);
  // From each word, bracket and quote on.
  const ends = [...text.matchAll(/(?<!\w)\w|["'`([{]/g)].map(({ index }) => text.slice(index))
    .filter((end) => inWord || reply === end || !mayRepeat.test(end));
  const operator = operatorAtEnd.exec(text)?.[0] ?? "", quote = /["'`]$/.exec(line)?.[0] ?? "";
  // A string that has just begun, and that the reply begins again: its quotes come in pairs.
  const inPairs = (code: string) => code.split(quote).length % 2 === 1;
  const begun = quote && !inPairs(line) && inPairs(reply) ? quote : "";
  for (const end of [text, text.trimStart(), ...ends, operator, begun]) {
    const rest = reply.slice(end.length);
    // After a space the caret is no longer in that word: `let ` and `letter`.
    if (!end || !reply.startsWith(end) || (spaced && /\w$/.test(end) && /^\w/.test(rest))) continue;
    return reply.length - (spaced ? rest.replace(/^[ \t]+/, "") : rest).length;
  }
  return 0;
}

// Without the statements at its end that already follow the caret's line. Closing brackets alone stay: they may be its own.
function withoutNext(reply: string, after: string): string {
  const plain = (text: string) => `${text.trim().replace(/\s+/g, " ")} `;
  const next = plain(after.slice(after.indexOf("\n") + 1 || after.length));
  for (const { index } of reply.matchAll(/\n|(?<=[;{}])\s/g)) {
    const rest = reply.slice(index);
    if (/\w/.test(rest) && next.startsWith(plain(rest))) return reply.slice(0, index);
  }
  return reply;
}

const openers: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const stringOrBracket = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|[()[\]{}]/g;

// Up to where it closes the bracket or string the caret is in, when that is closed right of the caret already: the editor
// does so by itself.
function withoutClosed(reply: string, line: string, after: string): string {
  const closer = after[0], opener = openers[closer];
  if (/^["'`]$/.test(closer)) return line.split(closer).length % 2 === 0 ? reply.split(new RegExp(`(?<!\\\\)${closer}`))[0] : reply;
  if (!opener) return reply;
  let open = 0;
  for (const { 0: found, index } of reply.matchAll(stringOrBracket)) {
    if (found === opener) open++;
    else if (found === closer && open-- === 0) return reply.slice(0, index);
  }
  return reply;
}

// The text to insert, without the fences some models add anyway, and with the space they leave out after a word.
export function cleanSuggestion(text: string, before: string, after = ""): string {
  const line = before.slice(before.lastIndexOf("\n") + 1);
  const [reply, ...marked] = text.replace(/^```[\w-]*\n?/, "").replace(/\n?```\s*$/, "").split(caretMark);
  // A model that writes the marker too says what is around it, and maybe something new before it.
  if (marked.length && before.endsWith(reply)) return "";
  const start = repeated(reply, line);
  const rest = withoutClosed(withoutNext(reply.slice(start), after).trimEnd(), line, after);
  return !start && spacedWord.test(line) && /^\w/.test(rest) ? ` ${rest}` : rest;
}

const noRoom: Record<NonNullable<LlmReply["cut"]>, string> = {
  limit: "The model used all its room before it wrote any code, most likely by thinking first. Pick one that answers at once in Settings > Plugins > Code.",
  context: "The file nearly fills the model's context, so there was no room for code. Raise its context (on an AI Node: Models and hardware, Context), or pick a model with more.",
};
const fewerDocs = " Or send fewer docs: untick some in the Docs panel, or set a lower limit there.";

// "loading": the model isn't in memory yet. "none": it had nothing to add at this place.
export type SuggestionState = { status: "idle" | "asking" | "loading" | "ready" | "none" } | { status: "failed"; message: string };

// An answer that takes longer may be waiting for its model to load.
const slowMs = 2000;

const nowhere: CaretText = { file: "", language: "", before: "", after: "" };
const stopped = (signal: AbortSignal) => new Promise<never>((_, reject) => {
  if (signal.aborted) reject(signal.reason);
  signal.addEventListener("abort", () => reject(signal.reason), { once: true });
});

// Asks for suggestions in a workspace, and keeps how the last one went. `onDocsRead`: one with docs was answered.
export function createSuggestions(workspaceId: string, docs: () => SuggestionDocs = noDocs, onDocsRead: (reply: LlmReply) => void = () => {}) {
  const [state, setState] = createSignal<SuggestionState>({ status: "idle" });
  let settled: SuggestionState = state();
  let latest = 0;
  const settle = (next: SuggestionState) => void setState((settled = next));
  async function givenText(): Promise<string> {
    const { passages, limit } = docs();
    return passages.length ? documentation(fitting(passages, limit ?? (await docsRoom(workspaceId)) ?? Infinity)) : "";
  }
  // Requests with docs go one after another: a server that takes several at once would read the docs for each. One that is
  // stopped leaves at once, also while its source is still looked for, which can take seconds.
  let last: Promise<unknown> = Promise.resolve();
  function inTurn<T>(signal: AbortSignal, request: () => Promise<T>): Promise<T> {
    const turn = last.then(() => {
      signal.throwIfAborted();
      return Promise.race([request(), stopped(signal)]);
    });
    last = turn.catch(() => {});
    return Promise.race([turn, stopped(signal)]);
  }

  async function ask(at: CaretText, signal: AbortSignal): Promise<string> {
    const id = ++latest;
    const current = () => id === latest;
    let given = "";
    setState({ status: "asking" });
    const slow = setTimeout(() => void aiLoading(suggestionTarget(workspaceId)).then((loading) => loading && current() && state().status === "asking" && setState({ status: "loading" }), () => {}), slowMs);
    const advice = () => (given ? fewerDocs : "");
    // Goes by the docs and the model there are once it is its turn.
    const request = async () => {
      const { found } = docs();
      given = await givenText();
      signal.throwIfAborted();
      return aiComplete(suggestionTarget(workspaceId), suggestionRequest(given, at, found), { maxTokens: answerTokens, temperature: 0.2, signal });
    };
    try {
      const reply = await (docs().passages.length ? inTurn(signal, request) : request());
      if (given) onDocsRead(reply);
      const text = cleanSuggestion(reply.text, at.before.slice(-mostBefore), at.after.slice(0, mostBelow));
      const failed = !text && !reply.text && reply.cut;
      if (current()) settle(failed ? { status: "failed", message: noRoom[failed] + (failed === "context" ? advice() : "") } : { status: text ? "ready" : "none" });
      return text;
    } catch (e) {
      // Stopped by the next key: how the one before went still holds.
      if (current()) settle(signal.aborted ? settled : { status: "failed", message: detailedMessage(e) + (isTooLong(e) ? advice() : "") });
      return "";
    } finally {
      clearTimeout(slow);
    }
  }
  // Makes the model read what a suggestion at this place would be asked with; without one, only the docs, unless they were
  // found for a line.
  const readAhead = (at: CaretText | null, options: ReadAheadOptions & { signal: AbortSignal }): Promise<ReadAhead | null> => inTurn(options.signal, async () => {
    const { found } = docs();
    const given = at || !found ? await givenText() : "";
    return given ? aiReadAhead(suggestionTarget(workspaceId), suggestionRequest(given, at ?? nowhere, found), options) : null;
  });
  // Forgets how it went, and what is still being asked: another model answers from here on.
  const reset = () => {
    latest++;
    settle({ status: "idle" });
  };
  return { state, ask, readAhead, reset };
}
