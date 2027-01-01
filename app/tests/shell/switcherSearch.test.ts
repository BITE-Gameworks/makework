import { describe, expect, it } from "vitest";
import type { PluginClient } from "../../src/api/client";
import { bestMatches, findMessages, matchRank, readMessages } from "../../src/shell/switcherSearch";

const names = (list: string[], words: string[]) => bestMatches(list, (n) => n, words, 10);

describe("quick switcher search", () => {
  it("puts exact names first, then beginnings, then words, then the middle", () => {
    expect(names(["my-art", "smart", "artists", "art"], ["art"])).toEqual(["art", "artists", "my-art", "smart"]);
  });

  it("finds a name with letters left out, after the real matches", () => {
    expect(names(["general", "signals"], ["gnl"])).toEqual(["general"]);
    expect(matchRank("general", ["x"])).toBeNull();
    expect(matchRank("mw-tasks", ["mw", "ta"])).toBeLessThan(10);
  });

  it("reads the messages once, with their files, newest first", async () => {
    const tables: Record<string, object[]> = {
      chat_messages: [
        { id: 1, channel_id: 5, author_id: 2, kind: "message", body: "Hello", created_at: "2026-01-01T00:00:00Z" },
        { id: 2, channel_id: 5, author_id: 2, kind: "message", body: "hello again", created_at: "2026-01-02T00:00:00Z" },
        { id: 3, channel_id: 5, author_id: 2, kind: "message", body: "hello gone", created_at: "2026-01-03T00:00:00Z", deleted: true },
        { id: 4, channel_id: 5, author_id: 2, kind: "join", body: "", created_at: "2026-01-04T00:00:00Z" },
      ],
      chat_attachments: [{ id: 1, message_id: 1, name: "Plan.PDF" }],
    };
    const messages = await readMessages({ read: async (table: string) => tables[table] } as unknown as PluginClient);
    const ids = (words: string[], allowed = () => true) => findMessages(messages, words, allowed, 10).map((m) => m.id);
    expect(ids(["hello"])).toEqual([2, 1]);
    expect(ids(["plan.pdf"])).toEqual([1]);
    expect(ids(["hello"], () => false)).toEqual([]);
  });
});
