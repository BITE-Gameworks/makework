import { decodeEmoji } from "../../../markdown/emoji";
import { counted, live, newest } from "../../overviewKit";
import type { OverviewProvider } from "../../types";

export const gitOverview: OverviewProvider = async (context) => {
  const repos = await context.rows("git_repos");
  const main = repos.filter((r) => !r.sub_path);
  const of = { column: "repo_id", ids: main.map((r) => r.id) };
  const commits = newest(await context.rows("git_commits", of), "authored_at");
  const branches = await context.rows("git_branches", of);
  const builds = live(await context.rows("git_builds"));
  const authors = new Map<string, number>();
  for (const c of commits) authors.set(String(c.author_name), (authors.get(String(c.author_name)) ?? 0) + 1);
  const commit = (c: (typeof commits)[number]) => ({
    title: decodeEmoji(String(c.message ?? "")).split("\n")[0], icon: "history", detail: String(c.author_name),
  });
  return {
    content: [
      { title: "Repositories", items: repos.map((r) => ({ title: String(r.sub_path || r.path || r.url), icon: "channel-git" })) },
      { title: "Branches", items: branches.map((b) => ({ title: String(b.name), icon: "channel-git" })) },
      { title: "Latest commits", items: commits.slice(0, 20).map(commit) },
      { title: "Build configurations", items: builds.map((b) => ({ title: String(b.name), icon: "box" })) },
    ],
    stats: [
      counted(commits.length, "commit"), { value: branches.length, label: branches.length === 1 ? "branch" : "branches" },
      counted(repos.length - main.length, "submodule"),
      ...(commits[0] ? [{ value: new Date(String(commits[0].authored_at)), label: "last commit" }] : []),
    ],
    members: [...authors].map(([name, count]) => ({ name, count })),
    contribution: "commit",
    texts: commits.map((c) => ({ text: String(c.message ?? ""), in: () => commit(c) })),
  };
};
