#!/usr/bin/env node
// Which of the parts released apart from the app (decision 0088) changed since their last release, so they get a
// release of their own: the node and AI Node by the source files their builds take in (built into a temporary
// folder), the servers by their folders. A part's last release is its newest `<part>-v*` tag, or the last app release
// that still carried it.
//   npm run release_parts
//   npm run release_parts -- --since v1.2.0   compares every part with that tag instead
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";

const app = fileURLToPath(new URL("..", import.meta.url));
const repo = join(app, "..");
const lastCombinedRelease = "v1.1.4";
const { values: args } = parseArgs({ options: { since: { type: "string" } } });

const servers = ["app/scripts/pack-servers.mjs", "app/scripts/server-setup.mjs"];
const parts = [
  { id: "node", config: "vite.node.config.ts", lock: true, files: ["app/scripts/pack-node.mjs", "app/scripts/node-package.mjs", "app/scripts/mediasoup-worker.sh"] },
  { id: "ai-node", config: "vite.ainode.config.ts", lock: true, files: ["app/scripts/pack-ainode.mjs"] },
  { id: "user-server", files: ["user-server/", ...servers] },
  { id: "turn-server", files: ["turn-worker/", ...servers] },
];

const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

function lastRelease(id) {
  const tags = git("tag", "--list", `${id}-v*`, "--sort=-version:refname").split("\n").filter(Boolean);
  return tags[0] ?? lastCombinedRelease;
}

// Whether the installed packages differ, leaving out the app's own version, which every version raise changes.
function dependenciesChanged(since) {
  const read = (ref) => {
    const lock = JSON.parse(git("show", `${ref}:app/package-lock.json`));
    delete lock.version;
    delete lock.packages[""].version;
    return JSON.stringify(lock);
  };
  return read(since) !== read("HEAD");
}

// The repository paths of the source files a Vite build of `config` reads.
async function sourcesOf(config) {
  const seen = new Set();
  const outDir = mkdtempSync(join(tmpdir(), "makework-parts-"));
  try {
    await build({
      configFile: join(app, config),
      logLevel: "silent",
      build: { outDir, emptyOutDir: true },
      plugins: [{ name: "list-sources", load(id) { if (!id.includes("node_modules") && !id.startsWith("\0")) seen.add(relative(repo, id.split("?")[0])); return null; } }],
    });
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
  return [...seen];
}

for (const part of parts) {
  const since = args.since ?? lastRelease(part.id);
  const watched = [...part.files, ...(part.config ? await sourcesOf(part.config) : [])];
  const changed = git("diff", "--name-only", `${since}..HEAD`, "--", ...watched).split("\n").filter(Boolean);
  if (part.lock && dependenciesChanged(since)) changed.push("app/package-lock.json (dependencies)");
  if (!changed.length) console.log(`${part.id}: unchanged since ${since}`);
  else console.log(`${part.id}: ${changed.length} files changed since ${since}\n  ${changed.slice(0, 8).join("\n  ")}${changed.length > 8 ? "\n  ..." : ""}`);
}
