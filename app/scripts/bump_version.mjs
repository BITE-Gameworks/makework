// Raises the app version (first.second.third) in package.json and package-lock.json. By hand, from app/:
//   npm run bump_version -- minor    1.2.7 -> 1.3.0
//   npm run bump_version -- major    1.2.7 -> 2.0.0
// The third number is raised by .github/workflows/version.yml on a push to main (`patch --if-released`, which leaves a
// version alone that has no release tag yet). Commits nothing itself.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./isMain.mjs";

export function nextVersion(version, part) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`"${version}" isn't first.second.third.`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (part === "major") return `${major + 1}.0.0`;
  if (part === "minor") return `${major}.${minor + 1}.0`;
  if (part === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`Choose major or minor, not "${part}".`);
}

// Whether a version was released before `head`: `tags` is what `git ls-remote --tags` prints. A tag on `head` itself is the
// release being made of it. The node, AI Node and TURN server are released with the app's version too.
export function releasedBefore(version, tags, head) {
  const names = ["v", "node-v", "ai-node-v", "turn-server-v"].map((prefix) => `refs/tags/${prefix}${version}`);
  const commits = new Map();
  for (const line of tags.split("\n").filter(Boolean)) {
    const [commit, ref] = line.split("\t");
    // An annotated tag's commit is on the line after it, marked ^{}.
    commits.set(ref.replace(/\^\{\}$/, ""), commit);
  }
  return names.some((name) => commits.has(name) && commits.get(name) !== head);
}

const git = (...args) => execFileSync("git", args, { cwd: appFolder, encoding: "utf8" }).trim();

const appFolder = join(dirname(fileURLToPath(import.meta.url)), "..");

function rewriteJson(file, change) {
  const path = join(appFolder, file);
  const value = JSON.parse(readFileSync(path, "utf8"));
  change(value);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function main([part, flag]) {
  const current = JSON.parse(readFileSync(join(appFolder, "package.json"), "utf8")).version;
  if (flag === "--if-released" && !releasedBefore(current, git("ls-remote", "--tags", "origin"), git("rev-parse", "HEAD"))) {
    console.log(`Left at ${current}: it isn't released yet.`);
    return;
  }
  const next = nextVersion(current, part);
  rewriteJson("package.json", (pkg) => { pkg.version = next; });
  rewriteJson("package-lock.json", (lock) => {
    lock.version = next;
    lock.packages[""].version = next;
  });
  console.log(`${current} -> ${next}`);
}

if (isMain(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
