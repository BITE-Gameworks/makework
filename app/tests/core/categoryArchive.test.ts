import { describe, expect, it, vi } from "vitest";
import { Zip, ZipDeflate, strToU8 } from "fflate";
import type { Category, Channel } from "../../src/core/workspaces";

function channelZip(name: string): Blob {
  const parts: BlobPart[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    parts.push(chunk as BlobPart);
  });
  const entry = new ZipDeflate("channel.json");
  entry.mtime = new Date(2025, 0, 1);
  zip.add(entry);
  entry.push(strToU8(JSON.stringify({ name })), true);
  zip.end();
  return new Blob(parts);
}

const imported: { categoryId: number; file: Blob; ids?: { channel: number; rows: Map<number, number> }; links?: { workspace: string; copied: Map<number, unknown> } }[] = [];
let nextId = 1000;
vi.mock("../../src/p2p/ledger", () => ({ newRowId: () => nextId++ }));
vi.mock("../../src/core/serverless", () => ({ isServerless: () => true }));
vi.mock("../../src/core/workspaces", () => ({ addCategory: async (_w: string, name: string) => (name === "Game" ? 50 : 0) }));
vi.mock("../../src/core/channelArchive", () => ({
  exportChannel: async (_w: string, channel: Channel) => ({ blob: channelZip(channel.name), missing: channel.name === "art" ? 2 : 0, rows: [channel.id * 10] }),
  importChannel: async (_w: string, categoryId: number, file: Blob, ids?: { channel: number; rows: Map<number, number> }, links?: { workspace: string; copied: Map<number, unknown> }) => {
    imported.push({ categoryId, file, ids, links });
    return ids!.channel;
  },
}));

const { exportCategory, importCategory } = await import("../../src/core/categoryArchive");

const channel = (id: number, name: string, position: number) => ({ id, name, position, type: "chat", categoryId: 5 }) as unknown as Channel;

describe("category archives", () => {
  it("holds each channel's archive in the category's order and makes them again in a new category", async () => {
    const { blob, missing } = await exportCategory("w", { id: 5, name: "Game" } as Category, [channel(2, "art", 2), channel(1, "code", 1)]);
    expect(missing).toBe(2);
    // A file picked from disk can deliver the outer and inner ZIP headers in the same chunk.
    const { categoryId, channelIds } = await importCategory("w", new Blob([await blob.arrayBuffer()]));
    expect(categoryId).toBe(50);
    expect(imported.map((i) => i.categoryId)).toEqual([50, 50]);
    for (const [index, name] of ["code", "art"].entries()) {
      expect(new Uint8Array(await imported[index].file.arrayBuffer())).toEqual(new Uint8Array(await channelZip(name).arrayBuffer()));
    }
    expect(channelIds).toEqual(imported.map((i) => i.ids!.channel));
    // Each channel knows every copy ahead, so links between them can be rewritten.
    const copied = imported[0].links!.copied;
    expect(imported[0].links!.workspace).toBe("w");
    expect([...copied.keys()]).toEqual([1, 2]);
    expect(copied.get(2)).toBe(imported[1].ids);
    expect(imported[1].ids!.rows.has(20)).toBe(true);
  });

  it("refuses a .zip that isn't a category", async () => {
    await expect(importCategory("w", new Blob(["not a zip at all"]))).rejects.toThrow();
  });
});
