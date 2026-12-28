// Writes a quick fix into the channel's files that aren't open here. Each changes through its live text, so people who
// edit it at the same moment keep what they typed.
import type * as Y from "yjs";
import type { PluginClient } from "../../../api/client";
import { contentBlob } from "../../../core/content";
import { liveTextLocal, openLiveText } from "../../../core/liveText";
import { saveTextCopy, textChange, type CodeFile } from "./data";
import { bodyIn, changesOf, edited } from "./fixes";
import type { LspTextEdit } from "./lsp";

export interface FileFix { file: CodeFile; edits: LspTextEdit[]; base: string }
export interface Change { start: number; remove: number; insert: string }
export const changedMeanwhile = (name: string) => new Error(`${name} changed meanwhile. Try the fix again in a moment.`);

// Applies changes, the last place first.
export function applyChanges(doc: Y.Doc, ytext: Y.Text, changes: Change[]): void {
  doc.transact(() => {
    for (const { start, remove, insert } of changes) {
      if (remove) ytext.delete(start, remove);
      if (insert) ytext.insert(start, insert);
    }
  }, liveTextLocal);
}

async function openText(api: PluginClient, file: CodeFile) {
  let failed: unknown;
  const live = openLiveText({
    list: async () => (await api.call<{ rows: { id: number; data: string }[] }>("list-updates", { file_id: file.id })).rows,
    add: async (data, replaces) => (await api.call<{ id: number }>("add-update", { file_id: file.id, data, ...(replaces.length ? { replaces: JSON.stringify(replaces) } : {}) })).id,
    seed: async () => (file.hash ? (await contentBlob(file.hash, "text/plain")).text() : ""),
    onError: (error) => (failed = error),
  });
  await live.ready;
  if (failed) {
    await live.close();
    throw failed;
  }
  // Applies changes and saves them.
  const write = async (changes: Change[], workspaceId: string) => {
    applyChanges(live.doc, live.ytext, changes);
    const text = live.ytext.toString();
    await live.close();
    if (failed) throw failed;
    await saveTextCopy(api, file.id, file.name, text, workspaceId);
    return text;
  };
  return { text: live.ytext.toString(), write, close: () => live.close() };
}

// Opens the files and checks that each still is what the fix was made for. The result writes them all.
export async function prepareFix(api: PluginClient, workspaceId: string, fixes: FileFix[]): Promise<() => Promise<void>> {
  const opened: { fix: FileFix; live: Awaited<ReturnType<typeof openText>> }[] = [];
  const closeAll = () => Promise.all(opened.map(({ live }) => live.close()));
  try {
    for (const fix of fixes) {
      const live = await openText(api, fix.file);
      opened.push({ fix, live });
      if (live.text !== fix.base) throw changedMeanwhile(fix.file.name);
    }
  } catch (e) {
    await closeAll();
    throw e;
  }
  return async () => {
    for (const { fix, live } of opened) await live.write(changesOf(fix.base, fix.edits), workspaceId);
  };
}

// What turns one text into the other in a file that has `text` now, for undoing and redoing a fix. When others changed the
// file since, only the fix's own part is exchanged, as long as it is still there once.
export function exchangeIn(name: string, text: string, from: string, to: string): Change {
  const change = textChange(from, to);
  if (text === from) return change;
  const [before, after] = [from.slice(Math.max(0, change.start - 40), change.start), from.slice(change.start + change.remove, change.start + change.remove + 40)];
  const part = before + from.slice(change.start, change.start + change.remove) + after;
  const at = text.indexOf(part);
  if (at < 0 || text.indexOf(part, at + 1) >= 0) throw new Error(`${name} changed there since. Change it by hand.`);
  return { ...change, start: at + before.length };
}

// The result is the file's new text.
export async function exchangeText(api: PluginClient, workspaceId: string, file: CodeFile, from: string, to: string): Promise<string> {
  const live = await openText(api, file);
  try {
    return await live.write([exchangeIn(file.name, live.text, from, to)], workspaceId);
  } catch (e) {
    await live.close();
    throw e;
  }
}

export const fixedText = ({ base, edits }: FileFix) => edited(base, edits);
// Where a fix leaves something to write, or where it starts, in the text with the fix in it.
export function addedAt({ base, edits }: FileFix): { at: number; body: boolean } {
  const first = changesOf(base, edits).pop();
  const body = first ? bodyIn(first.insert) : null;
  return { at: (first?.start ?? 0) + (body ?? (first ? first.insert.length - first.insert.trimStart().length : 0)), body: body !== null };
}
