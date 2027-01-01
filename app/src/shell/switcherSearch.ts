// What the quick switcher searches: channel names, best matches first, and a workspace's messages.
import type { PluginClient } from "../api/client";
import { holdsWords } from "../core/searchQuery";
import { decodeEmoji } from "../markdown/emoji";

// How well a name answers the words, lower being better; null when it lacks one. A word may also be a name's initials
// or its letters with some left out ("gnl" finds "general"), after every name that holds it.
export function matchRank(name: string, words: readonly string[]): number | null {
  const lower = name.toLowerCase();
  let rank = 0;
  for (const word of words) {
    const at = lower.indexOf(word);
    if (lower === word) rank += 0;
    else if (at === 0) rank += 1;
    else if (at > 0 && /[^\p{L}\p{N}]/u.test(lower[at - 1])) rank += 2;
    else if (at > 0) rank += 3;
    else if (word.length > 1 && lettersInOrder(lower, word)) rank += 10;
    else return null;
  }
  return rank;
}

function lettersInOrder(name: string, word: string): boolean {
  let at = -1;
  for (const letter of word) {
    at = name.indexOf(letter, at + 1);
    if (at < 0) return false;
  }
  return name[0] === word[0];
}

// The best matches, in their own order where they match alike.
export function bestMatches<T>(items: readonly T[], nameOf: (item: T) => string, words: readonly string[], limit: number): T[] {
  return items.flatMap((item) => {
    const rank = matchRank(nameOf(item), words);
    return rank === null ? [] : [{ item, rank }];
  }).sort((a, b) => a.rank - b.rank).slice(0, limit).map(({ item }) => item);
}

export interface FoundMessage {
  id: number;
  channelId: number;
  authorId: number;
  createdAt: string;
  body: string;
  // What is searched: the words and the names of its files, in lower case.
  text: string;
}

// Every message, newest first, read in one go and made ready once, so typing only compares text.
export async function readMessages(api: PluginClient): Promise<FoundMessage[]> {
  const [messages, attachments] = await Promise.all([api.read("chat_messages"), api.read("chat_attachments")]);
  const files = new Map<number, string>();
  for (const a of attachments) files.set(Number(a.message_id), `${files.get(Number(a.message_id)) ?? ""} ${String(a.name)}`);
  return messages.filter((m) => (m.kind ?? "message") === "message" && m.deleted !== true).map((m) => ({
    id: Number(m.id), channelId: Number(m.channel_id), authorId: Number(m.author_id), createdAt: String(m.created_at), body: String(m.body ?? ""),
    text: `${decodeEmoji(String(m.body ?? ""))}${files.get(Number(m.id)) ?? ""}`.toLowerCase(),
  })).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function findMessages(messages: readonly FoundMessage[], words: string[], allowed: (message: FoundMessage) => boolean, limit: number): FoundMessage[] {
  const found: FoundMessage[] = [];
  for (const message of messages) {
    if (!holdsWords(message.text, words) || !allowed(message)) continue;
    found.push(message);
    if (found.length === limit) break;
  }
  return found;
}
