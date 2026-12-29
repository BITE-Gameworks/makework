// AI suggestions in the code editor: the text to insert at the caret, from the model picked in the code plugin's
// settings, else the Code role's (core/ai), and how asking for them goes, for the status bar.
import { createSignal } from "solid-js";
import { detailedMessage } from "../../../api/client";
import { aiComplete, aiLoading, type AiTarget } from "../../../core/ai";
import type { LlmReply } from "../../../core/llm";
import { codeSetting } from "./settings";

const instructions = "You complete code. You get a file with the marker <CURSOR> where the caret is. Reply with only the text to " +
  "insert at the marker: no explanation, no markdown fences, nothing that is already before or after it. Keep it short " +
  "(at most a few lines). Reply with nothing when no completion makes sense.";

const prompt = (file: string, language: string, before: string, after: string) =>
  `File: ${file} (${language})\n\n${before}<CURSOR>${after}`;

export const pickedModel = () => String(codeSetting("ai.model") ?? "").trim();
export const pickedPlace = () => String(codeSetting("ai.place") ?? "") || undefined;
export const suggestionTarget = (workspaceId: string): AiTarget => ({ workspaceId, model: pickedModel(), place: pickedPlace(), role: "code" });

const operatorAtEnd = /(?:<<|>>|::|->|=>|&&|\|\||[=!<>+\-*/%]=|\/\/)(\s*)$/;
// Words that something always follows after a space.
const spacedWord = /(?:^|\W)(?:return|else|case|throw|await|yield|typeof|import)$/;

// Where `reply` starts to say something new: models often begin with the line so far, or with the word or operator
// the caret is at.
function repeated(reply: string, line: string): number {
  for (const start of [line, line.trimStart()]) if (start.trim() && reply.startsWith(start)) return start.length;
  const operator = operatorAtEnd.exec(line);
  if (operator && reply.startsWith(operator[0].trimEnd())) {
    const after = reply.slice(operator[0].trimEnd().length);
    return reply.length - (operator[1] ? after.trimStart() : after).length;
  }
  if (!/\w$/.test(line)) return 0;
  for (let length = Math.min(line.length, reply.length); length > 0; length--) {
    const startsWord = /\w/.test(line[line.length - length]) && !/\w/.test(line[line.length - length - 1] ?? "");
    if (startsWord && line.endsWith(reply.slice(0, length))) return length;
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

// The text to insert, without the fences some models add anyway, and with the space they leave out after a word.
export function cleanSuggestion(text: string, before: string, after = ""): string {
  const line = before.slice(before.lastIndexOf("\n") + 1);
  const reply = text.replace(/^```[\w-]*\n?/, "").replace(/\n?```\s*$/, "");
  const start = repeated(reply, line);
  const rest = withoutNext(reply.slice(start), after).trimEnd();
  return !start && spacedWord.test(line) && /^\w/.test(rest) ? ` ${rest}` : rest;
}

const noRoom: Record<NonNullable<LlmReply["cut"]>, string> = {
  limit: "The model used all its room before it wrote any code, most likely by thinking first. Pick one that answers at once in Settings > Plugins > Code.",
  context: "The file nearly fills the model's context, so there was no room for code. Raise its context (on an AI Node: Models and hardware, Context), or pick a model with more.",
};

// "loading": the model isn't in memory yet. "none": it had nothing to add at this place.
export type SuggestionState = { status: "idle" | "asking" | "loading" | "ready" | "none" } | { status: "failed"; message: string };

// An answer that takes longer may be waiting for its model to load.
const slowMs = 2000;

// Asks for suggestions in a workspace, and keeps how the last one went.
export function createSuggestions(workspaceId: string) {
  const [state, setState] = createSignal<SuggestionState>({ status: "idle" });
  let settled: SuggestionState = state();
  let latest = 0;
  const settle = (next: SuggestionState) => void setState((settled = next));

  async function ask(file: string, language: string, before: string, after: string, signal: AbortSignal): Promise<string> {
    const id = ++latest;
    const current = () => id === latest;
    const target = suggestionTarget(workspaceId);
    const head = before.slice(-6000), tail = after.slice(0, 2000);
    setState({ status: "asking" });
    const slow = setTimeout(() => void aiLoading(target).then((loading) => loading && current() && state().status === "asking" && setState({ status: "loading" }), () => {}), slowMs);
    try {
      const reply = await aiComplete(target, [{ role: "system", content: instructions }, { role: "user", content: prompt(file, language, head, tail) }],
        { maxTokens: 128, temperature: 0.2, signal });
      const text = cleanSuggestion(reply.text, head, tail);
      if (current()) settle(text ? { status: "ready" } : !reply.text && reply.cut ? { status: "failed", message: noRoom[reply.cut] } : { status: "none" });
      return text;
    } catch (e) {
      // Stopped by the next key: how the one before went still holds.
      if (current()) settle(signal.aborted ? settled : { status: "failed", message: detailedMessage(e) });
      return "";
    } finally {
      clearTimeout(slow);
    }
  }
  // Forgets how it went, and what is still being asked: another model answers from here on.
  const reset = () => {
    latest++;
    settle({ status: "idle" });
  };
  return { state, ask, reset };
}
