#!/usr/bin/env node
// Which of the parts released apart from the app (decision 0088) changed since their last release, so they get a
// release of their own: the node and AI Node by what their builds put out (built at the last release and now, with the
// version left out, so changes to types, comments or code the build leaves out don't count), the servers by their
// folders and the setup that goes into their download. Packages count only where a part installs them beside its
// build (`installs`); bundled ones show in the build. A part's last release is its newest `<part>-v*` tag, or the last app release
// that still carried it.
//   npm run release_parts
//   npm run release_parts -- --since v1.2.0   compares every part with that tag instead
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";

const app = fileURLToPath(new URL("..", import.meta.url));
const repo = join(app, "..");
const lastCombinedRelease = "v1.1.4";
const { values: args } = parseArgs({ options: { since: { type: "string" } } });

const servers = ["app/scripts/server-setup.mjs"];
const parts = [
  { id: "node", config: "vite.node.config.ts", installs: ["maxmind", "mediasoup"], files: ["app/scripts/pack-node.mjs", "app/scripts/node-package.mjs", "app/scripts/mediasoup-worker.sh"] },
  { id: "ai-node", config: "vite.ainode.config.ts", files: ["app/scripts/pack-ainode.mjs"] },
  { id: "user-server", files: ["user-server/", ...servers] },
  { id: "turn-server", files: ["turn-worker/", ...servers] },
];

const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

function lastRelease(id) {
  const tags = git("tag", "--list", `${id}-v*`, "--sort=-version:refname").split("\n").filter(Boolean);
  return tags[0] ?? lastCombinedRelease;
}

// The installed packages as of `ref`, leaving out the app's own version, which every version raise changes.
function lockOf(ref) {
  const lock = JSON.parse(git("show", `${ref}:app/package-lock.json`));
  delete lock.version;
  delete lock.packages[""].version;
  return JSON.stringify(lock);
}

// The lock entries of `names` and everything they depend on, as of `ref`.
function installedOf(ref, names) {
  const { packages } = JSON.parse(lockOf(ref));
  const found = {};
  const visit = (name, from) => {
    for (let dir = from; ; dir = dir.slice(0, dir.lastIndexOf("/node_modules"))) {
      const path = `${dir}${dir ? "/" : ""}node_modules/${name}`;
      if (packages[path]) {
        if (found[path]) return;
        found[path] = packages[path];
        for (const dep of Object.keys({ ...packages[path].dependencies, ...packages[path].optionalDependencies })) visit(dep, path);
        return;
      }
      if (!dir) return;
    }
  };
  for (const name of names) visit(name, "");
  return found;
}
function installsChanged(since, names) {
  const before = installedOf(since, names);
  const now = installedOf("HEAD", names);
  return [...new Set([...Object.keys(before), ...Object.keys(now)])]
    .filter((path) => JSON.stringify(before[path]) !== JSON.stringify(now[path])).map((path) => path.replace(/^node_modules\//, ""));
}

// Builds are kept by what they are built from: the app's files and packages at a commit, without its version, so the
// commit that only raises the version reuses the build of the one before. Uncommitted changes are never kept.
const cacheDir = join(app, "node_modules", ".cache", "release-parts");
const appFiles = ["app", ":!app/package.json", ":!app/package-lock.json", ":!app/perf"];
function cacheKey(ref, config) {
  const files = git("ls-tree", "-r", ref, "--", "app").split("\n").filter((line) => !/\tapp\/(package\.json|package-lock\.json|perf\/)/.test(line)).join("\n");
  return createHash("sha256").update(config).update(files).update(lockOf(ref)).digest("hex").slice(0, 24);
}
const uncommitted = () => git("status", "--porcelain", "--", ...appFiles) !== "";
function cached(key) {
  const file = join(cacheDir, `${key}.json`);
  if (!existsSync(file)) return undefined;
  const { sources, output } = JSON.parse(readFileSync(file, "utf8"));
  return { sources, output: new Map(Object.entries(output)) };
}
function keep(key, built) {
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(join(cacheDir, `${key}.json`), JSON.stringify({ sources: built.sources, output: Object.fromEntries(built.output) }));
}

// Builds `config` from the checkout at `root` and returns the source files it read (repository paths) and a hash of
// each file it wrote. The version is the same in every build, so a version raise alone changes nothing.
async function buildOf(root, config) {
  const seen = new Set();
  const outDir = mkdtempSync(join(tmpdir(), "makework-parts-"));
  const appRoot = join(root, "app");
  try {
    await build({
      configFile: join(appRoot, config),
      root: appRoot,
      logLevel: "silent",
      define: { __APP_VERSION__: JSON.stringify("0.0.0") },
      build: { outDir, emptyOutDir: true },
      plugins: [{ name: "list-sources", load(id) { if (!id.includes("node_modules") && !id.startsWith("\0")) seen.add(relative(root, id.split("?")[0])); return null; } }],
    });
    // Bundles name each module's path from the working folder in a comment; the same file must hash the same anywhere.
    const here = relative(process.cwd(), appRoot);
    const output = new Map();
    for (const file of readdirSync(outDir, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const path = join(file.parentPath, file.name);
      const text = here ? readFileSync(path, "latin1").replaceAll(`${here}/`, "") : readFileSync(path, "latin1");
      output.set(relative(outDir, path), createHash("sha256").update(text).digest("hex"));
    }
    return { sources: [...seen], output };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

// The output files that differ between the build at `since` and now, or undefined when the old build fails.
async function builtChanges(since, config) {
  let now;
  if (uncommitted()) now = await buildOf(repo, config);
  else {
    const key = cacheKey("HEAD", config);
    now = cached(key);
    if (!now) keep(key, now = await buildOf(repo, config));
  }
  const key = cacheKey(since, config);
  let before = cached(key);
  if (!before) {
    const checkout = mkdtempSync(join(tmpdir(), "makework-parts-at-"));
    try {
      git("worktree", "add", "--quiet", "--detach", "--force", checkout, since);
      symlinkSync(join(app, "node_modules"), join(checkout, "app", "node_modules"));
      before = await buildOf(checkout, config).catch(() => undefined);
      if (before) keep(key, before);
    } finally {
      git("worktree", "remove", "--force", checkout);
      rmSync(checkout, { recursive: true, force: true });
    }
  }
  if (!before) return { now };
  const files = new Set([...now.output.keys(), ...before.output.keys()]);
  return { now, differ: [...files].filter((f) => now.output.get(f) !== before.output.get(f)) };
}

const report = (id, since, changed) => {
  if (!changed.length) console.log(`${id}: unchanged since ${since}`);
  else console.log(`${id}: ${changed.length} changed since ${since}\n  ${changed.slice(0, 8).join("\n  ")}${changed.length > 8 ? "\n  ..." : ""}`);
};

for (const part of parts) {
  const since = args.since ?? lastRelease(part.id);
  const changed = git("diff", "--name-only", `${since}..HEAD`, "--", ...part.files).split("\n").filter(Boolean);
  if (part.installs) changed.push(...installsChanged(since, part.installs).map((name) => `installed package ${name}`));
  if (part.config) {
    const { now, differ } = await builtChanges(since, part.config);
    if (differ) changed.push(...differ.map((f) => `built ${f}`));
    else {
      console.log(`${part.id}: couldn't build it as of ${since}, so comparing its source files instead`);
      changed.push(...git("diff", "--name-only", `${since}..HEAD`, "--", ...now.sources).split("\n").filter(Boolean));
    }
  }
  report(part.id, since, changed);
}
