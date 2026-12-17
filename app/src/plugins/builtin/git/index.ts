import { solidView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { gitSkills, localGitSkills } from "./agentSkills";
import ConnectionSettings from "./ConnectionSettings";
import GitView from "./GitView";
import { startBackgroundWatch } from "./watch";
import { commitLinks, commitMentions } from "./mentions";
import { gitOverview } from "./overview";
import { appVersion } from "../../../core/version";

// Working copies on this device are checked for new remote commits even while their channel isn't open.
startBackgroundWatch();

export const gitPlugin: ClientPlugin = {
  manifest: {
    id: "makework.git",
    icon: "channel-git",
    name: "Version control",
    version: appVersion,
    description: "Branches and commit history of a GitHub, GitLab or local repository, imported for the whole workspace.",
    author: "MakeWork",
    contributes: {
      channelTypes: [
        { id: "git", label: "Version control", description: "A repository's history, branches and releases", icon: "channel-git", loader: "list" },
      ],
    },
  },
  agentSkills: { git: [...gitSkills, ...localGitSkills] },
  channelViews: { git: solidView(GitView) },
  datasets: {
    git: {
      commits: {
        label: "Commits",
        async read({ api, channel }) {
          const repos = await api.read("git_repos", { channel_id: channel.id });
          const main = new Set(repos.filter((r) => !r.sub_path).map((r) => r.id));
          return (await api.read("git_commits")).filter((c) => main.has(Number(c.repo_id))).map((c) => ({
            date: String(c.authored_at).slice(0, 10), author: String(c.author_name),
            commit: String(c.sha), subject: String(c.message).split("\n")[0],
          })).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
        },
      },
    },
  },
  overview: { git: gitOverview },
  links: { git: commitLinks },
  mentions: { git: commitMentions },
  settings: [{
    type: "custom", key: "connections", label: "Host connections", render: ConnectionSettings,
    hint: "Your tokens for GitHub and GitLab on this computer. Each version control channel uses one, picked from its More menu.",
  }],
};
