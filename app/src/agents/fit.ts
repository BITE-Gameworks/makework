// Fits a task's messages into the model's context, so there is always room left for its answer.
import { clip } from "./skillKit";
import { withText, type LlmMessage } from "../core/llm";

export interface TaskMessages {
  system: LlmMessage;
  // The chat before the request, oldest first.
  history: LlmMessage[];
  request: LlmMessage;
  // The steps since, each followed by its result.
  work: LlmMessage[];
}

// Close enough in every language: tokenizers work on bytes.
const bytesPerToken = 4;
const pictureTokens = 400;
// The chat keeps at least this part of the room, however long the results are.
const historyShare = 1 / 4;
// With less, the steps would tell the model nothing. What is too long even then is left to the server to refuse.
const leastRoom = 256;

const sum = (numbers: number[]): number => numbers.reduce((total, n) => total + n, 0);
const encoder = new TextEncoder();
const textTokens = (text: string): number => encoder.encode(text).length / bytesPerToken;
const sizeOf = ({ content }: LlmMessage): number =>
  (typeof content === "string" ? textTokens(content) : sum(content.map((part) => (part.type === "text" ? textTokens(part.text) : pictureTokens))));

// About how many tokens a model reads them as.
export const tokensOf = (messages: LlmMessage[]): number => sum(messages.map(sizeOf));

function newest(messages: LlmMessage[], room: number): LlmMessage[] {
  const kept: LlmMessage[] = [];
  let left = room;
  for (const message of messages.toReversed()) {
    left -= sizeOf(message);
    if (left < 0) break;
    kept.unshift(message);
  }
  return kept;
}

// What each may take of `room`: all it needs, or an equal part of what the smaller ones leave.
function shares(sizes: number[], room: number): number[] {
  const given: number[] = [];
  let left = room;
  const smallestFirst = sizes.map((size, i) => ({ size, i })).sort((a, b) => a.size - b.size);
  for (const [done, { size, i }] of smallestFirst.entries()) {
    given[i] = Math.min(size, left / (sizes.length - done));
    left -= given[i];
  }
  return given;
}

// The messages to send, in about `limit` tokens: the oldest chat is left out, then the longest results are cut. The
// newest result keeps at least half of the room, since the next step is about it.
export function fitMessages({ system, history, request, work }: TaskMessages, limit: number): LlmMessage[] {
  const room = Math.max(leastRoom, limit - tokensOf([system, request]));
  const sizes = work.map(sizeOf);
  const chat = newest(history, Math.max(room * historyShare, room - sum(sizes)));
  const left = room - tokensOf(chat);
  const older = sizes.slice(0, -1);
  const last = Math.min(sizes.at(-1) ?? 0, Math.max(left / 2, left - sum(older)));
  const given = [...shares(older, left - last), last];
  const cut = (message: LlmMessage, i: number): LlmMessage =>
    (given[i] < sizes[i] ? withText(message, (text) => clip(text, Math.floor(text.length * given[i] / sizes[i]))) : message);
  return [system, ...chat, request, ...work.map(cut)];
}
