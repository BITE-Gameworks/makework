#!/usr/bin/env node
// What a version still lacks before its release: `npm run release_check -- 1.3.0`. It sees whether the changelog, a docs
// page for every kind of channel and a performance report exist. Whether they tell about every change is for a person:
// it lists the commits to go through. Explore examples are checked by tests/core/explorePreset.test.ts.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./isMain.mjs";
import { readReports } from "./perf/report.mjs";

// Kinds of channels whose docs page has another name, and plugins that aren't channels of their own.
const pageNames = { git: "version-control", sound: "audio" };
const noPage = new Set(["sear"]);

export function changelogProblems(version, text) {
  if (text === undefined) return [`No changelog: write homepage/public/changelog/${version}.md, for users, like the one before it.`];
  const problems = [];
  if (!/^---\ndate: \d{4}-\d\d-\d\d\n---\n/.test(text)) problems.push(`${version}.md needs a "date: YYYY-MM-DD" front matter.`);
  if (!/^## (New|Changed|Fixed)$/m.test(text)) problems.push(`${version}.md needs a "## New", "## Changed" or "## Fixed" list.`);
  return problems;
}

export const docsProblems = (plugins, slugs) => plugins.filter((name) => !noPage.has(name) && !slugs.includes(pageNames[name] ?? name))
  .map((name) => `No docs page for ${name}: add one to homepage/public/docs/latest/ and its contents.json.`);

if (isMain(import.meta.url)) {
  const version = process.argv[2];
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
    console.error("Say which version: npm run release_check -- 1.3.0");
    process.exit(1);
  }
  const app = fileURLToPath(new URL("..", import.meta.url));
  const site = join(app, "../../homepage/public");
  const git = (...args) => execFileSync("git", args, { cwd: join(app, ".."), encoding: "utf8" }).trim();
  const problems = [];
  if (existsSync(site)) {
    const log = join(site, "changelog", `${version}.md`);
    problems.push(...changelogProblems(version, existsSync(log) ? readFileSync(log, "utf8") : undefined));
    const builtin = join(app, "src/plugins/builtin");
    const plugins = readdirSync(builtin).filter((name) => existsSync(join(builtin, name, "index.ts")));
    const { sections } = JSON.parse(readFileSync(join(site, "docs/latest/contents.json"), "utf8"));
    problems.push(...docsProblems(plugins, sections.flatMap((s) => s.pages.map((page) => page.slug))));
  } else problems.push("No homepage/ beside this repository: check it out from the hosting repository to check the changelog and docs.");

  const measured = readReports(join(app, "perf")).some(({ commit }) => {
    try {
      return commit && git("diff", "--name-only", commit, "HEAD", "--", ".", ":!app/perf") === "";
    } catch {
      return false;
    }
  });
  if (!measured) problems.push("No performance report for this code: npm run test:perf on the committed work, then commit app/perf/.");

  for (const problem of problems) console.log(`- ${problem}`);
  // The last version with a changelog, since a tag alone may never have been published.
  const tags = git("tag", "--list", "v*", "--sort=-version:refname").split("\n");
  const last = tags.find((tag) => tag !== `v${version}` && existsSync(join(site, "changelog", `${tag.slice(1)}.md`))) ?? tags[0];
  console.log(`${problems.length ? "\n" : ""}Look whether the changelog, docs/ and the docs site tell about each of these (since ${last}):`);
  console.log(git("log", "--no-merges", "--format=- %h %s", `${last}..HEAD`));
  console.log("\nThen run npm run release_parts: it tells which servers need a release of their own.");
  if (problems.length) process.exit(1);
}
