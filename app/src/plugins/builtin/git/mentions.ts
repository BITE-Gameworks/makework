// Commits as things other channels link to: their links, and the newest ones for a channel connected to the repository.
import { decodeEmoji } from "../../../markdown/emoji";
import { desktop } from "../../../core/desktop";
import { localFolder } from "./data";
import type { LinkProvider, LinkResult, MentionRead, MentionSource } from "../../types";

type Row = Record<string, unknown>;

const titleOf = (commit: Row) => `${String(commit.sha).slice(0, 7)} ${decodeEmoji(String(commit.message ?? "")).split("\n")[0]!.slice(0, 100)}`.trim();

// The newest commits of the channel's repository and its submodules; with `branch`, of those that have it, only what is
// in it.
async function newest(channelId: number, read: MentionRead, limit: number, branch?: string): Promise<{ commit: Row; sub: string }[]> {
  const repos = await read("git_repos", { channel_id: channelId });
  const all = await Promise.all(repos.map(async (repo) => {
    const repo_id = Number(repo.id);
    const heads = branch === undefined ? null : (await read("git_branches", { repo_id, name: branch })).map((b) => String(b.head));
    if (heads?.length === 0) return [];
    const commits = await read("git_commits", { repo_id });
    const within = heads ? reachable(commits, heads) : commits;
    return within.map((commit) => ({ commit, sub: String(repo.sub_path ?? "") }));
  }));
  return all.flat().sort((a, b) => String(b.commit.authored_at).localeCompare(String(a.commit.authored_at))).slice(0, limit);
}

// The commits that can be reached from `heads` through their parents.
function reachable(commits: Row[], heads: string[]): Row[] {
  const bySha = new Map(commits.map((c) => [String(c.sha), c]));
  const seen = new Set<string>();
  const found: Row[] = [];
  const next = [...heads];
  while (next.length) {
    const sha = next.pop()!;
    const commit = bySha.get(sha);
    if (!commit || seen.has(sha)) continue;
    seen.add(sha);
    found.push(commit);
    next.push(...String(commit.parents ?? "").split(" "));
  }
  return found;
}

function matches(commit: Row, query: string): boolean {
  const text = `${commit.sha} ${commit.author_name} ${decodeEmoji(String(commit.message ?? ""))}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

export const commitMentions: MentionSource = {
  noun: "commit",
  async recent(query, limit, { channelId, read, part }) {
    return (await newest(channelId, read, limit, part)).filter(({ commit }) => matches(commit, query.trim())).map(({ commit, sub }): LinkResult => ({
      kind: "commit", id: Number(commit.id), title: titleOf(commit),
      detail: [commit.author_name, String(commit.authored_at).slice(0, 10), sub].filter(Boolean).join(", "),
    }));
  },
  parts: {
    noun: "branch", plural: "branches",
    // The main repository's before its submodules', each with the default branch first.
    async list({ channelId, read }) {
      const repos = (await read("git_repos", { channel_id: channelId })).sort((a, b) => String(a.sub_path ?? "").localeCompare(String(b.sub_path ?? "")));
      const names = await Promise.all(repos.map(async (repo) => (await read("git_branches", { repo_id: Number(repo.id) })).map((b) => String(b.name))
        .sort((a, b) => Number(b === repo.default_branch) - Number(a === repo.default_branch) || a.localeCompare(b))));
      return [...new Set(names.flat())];
    },
  },
  work: (channel, { workspaceId, channelId }) => {
    const folder = desktop?.git && localFolder(workspaceId, channelId);
    return `The work is done in the repository of the version control channel ${channel}: ${folder ? `its folder on this computer is ${folder}; ` : "ask git_local_folder for its folder on this computer and "}`
      + "change the files there, look at git_changes, and commit with git_commit.";
  },
};

export const commitLinks: LinkProvider = {
  async resolve(target, context) {
    if (target.kind !== "commit") return null;
    const [commit] = await context.api.read("git_commits", { id: Number(target.id) });
    return commit ? { title: titleOf(commit), detail: String(commit.author_name ?? "") } : null;
  },
};
