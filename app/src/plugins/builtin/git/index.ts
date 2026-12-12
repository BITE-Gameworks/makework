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
  overview: { git: gitOverview },
  links: { git: commitLinks },
  mentions: { git: commitMentions },
  settings: [{
    type: "custom", key: "connections", label: "Host connections", render: ConnectionSettings,
    hint: "Your tokens for GitHub and GitLab on this computer. Each version control channel uses one, picked from its More menu.",
  }],
};
