// Commits offered to channels connected to a repository.
import { describe, expect, it } from "vitest";
import { commitLinks, commitMentions } from "../../../../src/plugins/builtin/git/mentions";
import type { LinkContext } from "../../../../src/plugins/types";

const rows: Record<string, Record<string, unknown>[]> = {
  git_repos: [{ id: 1, channel_id: 5, sub_path: "" }, { id: 2, channel_id: 5, sub_path: "libs/core" }, { id: 3, channel_id: 6, sub_path: "" }],
  git_commits: [
    { id: 10, repo_id: 1, sha: "aaaaaaaa1", author_name: "Ana", authored_at: "2030-01-01", message: "Add the menu\n\nIt opens" },
    { id: 11, repo_id: 1, sha: "bbbbbbbb2", author_name: "Bo", authored_at: "2030-01-03", message: "Fix the jump" },
    { id: 12, repo_id: 2, sha: "cccccccc3", author_name: "Ana", authored_at: "2030-01-02", message: "Faster core" },
    { id: 13, repo_id: 3, sha: "dddddddd4", author_name: "Ana", authored_at: "2030-01-04", message: "Elsewhere" },
  ],
};
const read = async (table: string, where: Record<string, unknown> = {}) =>
  rows[table].filter((r) => Object.entries(where).every(([key, value]) => r[key] === value));
const recent = async (query: string, limit: number) => (await commitMentions.recent(query, limit, { channelId: 5, read })).map((c) => c.id);

describe("commit mentions", () => {
  it("list the channel's newest commits, submodules included", async () => {
    expect(await recent("", 20)).toEqual([11, 12, 10]);
    expect((await commitMentions.recent("", 2, { channelId: 5, read }))[1]).toEqual({
      kind: "commit", id: 12, title: "ccccccc Faster core", detail: "Ana, 2030-01-02, libs/core",
    });
  });

  it("search only among the last ones asked for, by sha, author and message", async () => {
    expect(await recent("ana", 20)).toEqual([12, 10]);
    expect(await recent("BBBB", 20)).toEqual([11]);
    expect(await recent("menu opens", 20)).toEqual([10]);
    expect(await recent("menu", 2)).toEqual([]);
  });

  it("name a linked commit", async () => {
    const context = { api: { read } } as unknown as LinkContext;
    expect(await commitLinks.resolve!({ kind: "commit", id: 10 }, context)).toEqual({ title: "aaaaaaa Add the menu", detail: "Ana" });
    expect(await commitLinks.resolve!({ kind: "commit", id: 99 }, context)).toBeNull();
  });
});
