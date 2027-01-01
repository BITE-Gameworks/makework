import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../src/api/client";
import { MockTransport } from "../../src/mock/transport";
import type { BotContext } from "../../src/plugins/types";
import { MockBackend } from "../../src/system/backend";
import { git } from "../../src/system/git";

const sha = "a".repeat(40);
const fake = vi.hoisted(() => ({ origin: "", approveFolder: vi.fn() }));
const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../src/core/storage", async (original) => ({
  ...await original<typeof import("../../src/core/storage")>(),
  readJson: (key: string, fallback: unknown) => kept.get(key) ?? fallback, writeJson: (key: string, value: unknown) => void kept.set(key, value), removeKey: (key: string) => void kept.delete(key),
}));
vi.mock("../../src/core/desktop", async (original) => ({ ...await original<typeof import("../../src/core/desktop")>(), desktop: { git: {
  approveFolder: fake.approveFolder, useAccount: async () => {}, submodules: async () => ({ origin: "", submodules: [] }),
  branches: async () => ({ current: "main", branches: [{ name: "main", head: sha }] }), status: async () => ({ branch: "main", files: [] }),
  log: async () => [{ sha, parents: [], author_name: "Ann", author_email: "a@x", authored_at: "2026-01-01T00:00:00Z", message: "First" }],
} } }));

const { localGitSkills } = await import("../../src/plugins/builtin/git/agentSkills");

describe("git_folder_link", () => {
  const backend = new MockBackend({ userId: 7 });
  backend.load(git);
  const api = new ApiClient(new MockTransport(backend)).plugin("git");
  const context = {
    workspaceId: "w", bot: { id: 1, nickname: "Bot" }, channels: async () => [{ id: 1, name: "repo", type: "git" }, { id: 2, name: "hosted", type: "git" }],
    read: async (_plugin: string, table: string, where?: Record<string, never>) => api.read(table, where), write: () => api,
  } as unknown as BotContext;
  const run = (name: string, args: Record<string, string>) => localGitSkills.find((s) => s.name === name)!.run(context, args, { ai: {}, imageSide: 512 } as never);
  beforeEach(() => fake.approveFolder.mockReset().mockImplementation(async (path: string) => ({ path, name: "game", origin: fake.origin })));

  it("makes the folder an empty channel's repository once the member agrees", async () => {
    fake.approveFolder.mockRejectedValueOnce(new Error("Not linked: the member said no."));
    await expect(run("git_folder_link", { channel: "repo", folder: "/code/game" })).rejects.toThrow("said no");
    expect(await api.read("git_repos")).toEqual([]);
    expect(await run("git_folder_link", { channel: "repo", folder: "/code/game" })).toBe("Linked #repo to /code/game. Imported 1 commit.");
    expect(fake.approveFolder).toHaveBeenLastCalledWith("/code/game", { workspaceId: "w", asker: "Bot", channel: "repo", imports: true });
    expect(await run("git_local_folder", { channel: "repo", repo: "" })).toContain("/code/game (on main");
    await run("git_folder_unlink", { channel: "repo" });
    await expect(run("git_local_folder", { channel: "repo", repo: "" })).rejects.toThrow("not linked");
  });

  it("takes only a copy of the repository a channel has", async () => {
    await api.call("set-repo", { channel_id: 2, provider: "github", host: "github.com", path: "a/b", default_branch: "main" });
    fake.origin = "https://github.com/a/other";
    await expect(run("git_folder_link", { channel: "hosted", folder: "/code/b" })).rejects.toThrow("not this channel's repository (github.com/a/b)");
    fake.origin = "git@github.com:a/b.git";
    expect(await run("git_folder_link", { channel: "hosted", folder: "/code/b" })).toBe("Linked #hosted to /code/b.");
  });
});
