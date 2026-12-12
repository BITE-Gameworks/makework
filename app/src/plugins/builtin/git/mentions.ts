// Commits as things other channels link to: their links, and the newest ones for a channel connected to the repository.
import { decodeEmoji } from "../../../markdown/emoji";
import type { LinkProvider, LinkResult, MentionRead, MentionSource } from "../../types";

type Row = Record<string, unknown>;

const titleOf = (commit: Row) => `${String(commit.sha).slice(0, 7)} ${decodeEmoji(String(commit.message ?? "")).split("\n")[0]!.slice(0, 100)}`.trim();

// The newest commits of the channel's repository and its submodules.
async function newest(channelId: number, read: MentionRead, limit: number): Promise<{ commit: Row; sub: string }[]> {
  const repos = await read("git_repos", { channel_id: channelId });
  const all = await Promise.all(repos.map(async (repo) =>
    (await read("git_commits", { repo_id: Number(repo.id) })).map((commit) => ({ commit, sub: String(repo.sub_path ?? "") }))));
  return all.flat().sort((a, b) => String(b.commit.authored_at).localeCompare(String(a.commit.authored_at))).slice(0, limit);
}

function matches(commit: Row, query: string): boolean {
  const text = `${commit.sha} ${commit.author_name} ${decodeEmoji(String(commit.message ?? ""))}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

export const commitMentions: MentionSource = {
  noun: "commit",
  async recent(query, limit, { channelId, read }) {
    return (await newest(channelId, read, limit)).filter(({ commit }) => matches(commit, query.trim())).map(({ commit, sub }): LinkResult => ({
      kind: "commit", id: Number(commit.id), title: titleOf(commit),
      detail: [commit.author_name, String(commit.authored_at).slice(0, 10), sub].filter(Boolean).join(", "),
    }));
  },
  work: (channel) => `The work is done in the repository of the version control channel ${channel}: ask git_local_folder for its folder `
    + "on this computer and change the files there, look at git_changes, and commit with git_commit.",
};

export const commitLinks: LinkProvider = {
  async resolve(target, context) {
    if (target.kind !== "commit") return null;
    const [commit] = await context.api.read("git_commits", { id: Number(target.id) });
    return commit ? { title: titleOf(commit), detail: String(commit.author_name ?? "") } : null;
  },
};
