// The channel's shared files as the code view opens them, over rows kept as the code plugin keeps them.
import { createRoot } from "solid-js";
import * as Y from "yjs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fromBase64, toBase64 } from "../../../../src/core/liveText";
import { createChannelSource } from "../../../../src/plugins/builtin/code/channelSource";
import type { CodeFile } from "../../../../src/plugins/builtin/code/data";
import type { CodeSource } from "../../../../src/plugins/builtin/code/source";
import type { ChannelContext } from "../../../../src/plugins/types";

vi.mock("../../../../src/plugins/builtin/code/tree", () => ({ createCodeTree: () => ({}) }));
vi.mock("../../../../src/plugins/builtin/code/data", async (original) => ({ ...(await original<object>()), saveTextCopy: async () => {} }));

const rows = new Map<number, { id: number; data: string }[]>();
const listeners = new Set<(event: { table: string }) => void>();
let nextRow = 1;
let listed: number[] = [];
const add = (file: number, data: string) => {
  rows.set(file, [...(rows.get(file) ?? []), { id: nextRow, data }]);
  listeners.forEach((listener) => listener({ table: "code_updates" }));
  return { id: nextRow++ };
};
const api = {
  async call(tool: string, args: { file_id: number; data: string }) {
    if (tool !== "list-updates") return add(args.file_id, args.data);
    listed.push(args.file_id);
    return { rows: [...(rows.get(args.file_id) ?? [])] };
  },
  onEvent(listener: (event: { table: string }) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
// Someone else types at the start of a file.
const typed = (file: number, text: string) => {
  const doc = new Y.Doc();
  for (const row of rows.get(file) ?? []) Y.applyUpdate(doc, fromBase64(row.data));
  const before = Y.encodeStateVector(doc);
  doc.getText("body").insert(0, text);
  add(file, toBase64(Y.encodeStateAsUpdate(doc, before)));
};
const fileOf = (id: number) => ({ id, name: `${id}.ts`, hash: null, size: 0, kind: "file" }) as unknown as CodeFile;

let source: CodeSource, leave: () => void;
const open = async (id: number, cancelled = () => false) => {
  const opened = await source.openText(fileOf(id), cancelled, () => {});
  return typeof opened === "object" ? opened.text : null;
};
beforeEach(() => {
  rows.clear();
  listeners.clear();
  listed = [];
  source = createRoot((dispose) => {
    leave = dispose;
    return createChannelSource({ api, channel: { id: 1 }, workspace: { id: "w" } } as unknown as ChannelContext, "w:1", (error) => { throw error; }, () => {});
  });
});
afterEach(() => leave());

it("gives a text that is still open again, with what others typed since", async () => {
  const first = (await open(1))!;
  first.ytext.insert(0, "mine");
  await first.flush();
  await open(2);
  listed = [];
  typed(1, "theirs, ");
  await vi.waitFor(() => expect(listed).toContain(2));
  // Only the file opened last is read again whenever someone types.
  expect(listed).not.toContain(1);
  expect(first.ytext.toString()).toBe("mine");

  const again = (await open(1))!;
  expect(again.ytext).toBe(first.ytext);
  expect(again.ytext.toString()).toBe("theirs, mine");
  typed(1, "more ");
  await vi.waitFor(() => expect(again.ytext.toString()).toBe("more theirs, mine"));
});

it("opens a closed text anew, also while it is closing", async () => {
  const first = (await open(1))!;
  first.ytext.insert(0, "mine");
  const closing = first.close();
  const again = (await open(1))!;
  await closing;
  expect(again.ytext).not.toBe(first.ytext);
  await vi.waitFor(() => expect(again.ytext.toString()).toBe("mine"));
  again.ytext.insert(4, " again");
  await again.flush();
  expect(rows.get(1)).toHaveLength(2);
});

it("keeps an open text when opening it again is given up", async () => {
  const first = (await open(1))!;
  expect(await open(1, () => true)).toBeNull();
  first.ytext.insert(0, "mine");
  expect((await open(1))!.ytext).toBe(first.ytext);
  // One that was never open leaves nothing behind.
  const before = listeners.size;
  expect(await open(2, () => true)).toBeNull();
  expect(listeners.size).toBe(before);
});
