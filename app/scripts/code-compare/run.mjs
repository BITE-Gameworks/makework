// `npm run compare:code`: the same projects in VS Code and in MakeWork's code view (development build), asked the
// same questions about each file; the report says where MakeWork's answers differ. Windows open while it runs.
// Everything it downloads or writes (VS Code profiles and extensions, language servers, copies of the projects, the
// reports) is in a cache folder outside the repository: ~/.cache/makework-code-compare unless --cache=<dir>.
// The languages the web app handles in the page (TypeScript, JavaScript, JSON, CSS, HTML) are also asked in the web app,
// which reads a channel's own files instead of a run folder.
// Options: --only=typescript,rust (projects/ folder names), --editors=vscode,makework,web, --profiles=default,servers,
// --timeout=<seconds a file gets to be ready, 120>, --vscode=<VS Code's program>, --measure[=<seconds>, 30]: also the
// processes, memory and CPU of both editors while coding and waiting (Linux).
import { spawn } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCodeTools } from "../../electron/codeTools.js";
import { addProject, approveServers, probeInMakework, startMakework } from "./makework.mjs";
import { canMeasure } from "./measure.mjs";
import { loadProjects } from "./projects.mjs";
import { writeReport } from "./report.mjs";
import { findVscode, prepareProfile, probeInVscode, profiles } from "./vscode.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const [key, ...value] = arg.replace(/^--/, "").split("=");
  return [key, value.join("=") || "true"];
}));
const list = (value, fallback) => (value ? value.split(",").map((each) => each.trim()).filter(Boolean) : fallback);
// Its real path (a home folder can be a link, as /home to /var/home): clangd indexes a project only when the paths in
// its compile commands are the ones the editor opened.
const cache = (() => {
  const dir = path.resolve(args.cache ?? path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "makework-code-compare"));
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
})();
const editors = list(args.editors, ["makework", "web", "vscode"]);
const profileNames = list(args.profiles, Object.keys(profiles));
const measure = args.measure ? { seconds: Number(args.measure) > 0 ? Number(args.measure) : 30 } : null;
const options = { timeout: Number(args.timeout ?? 120) * 1000, quiet: 6000, measure };
const started = new Date();
const log = (text) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${text}`);

// The MakeWork language server for each project, by its id in electron/codeTools.js.
const serverOf = { python: "python", rust: "rust", c: "c", cpp: "c", csharp: "csharp", shell: "shell", go: "go", java: "java" };

// Both editors get a home folder of their own in the cache; toolchains that live in the real one stay found.
const home = path.join(cache, "home");
mkdirSync(home, { recursive: true });
const env = { ...process.env, HOME: home };
env.RUSTUP_HOME ??= path.join(os.homedir(), ".rustup");
env.CARGO_HOME ??= path.join(os.homedir(), ".cargo");
Object.assign(env, { DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1" });
for (const key of Object.keys(env)) if (/^(VSCODE_|ELECTRON_RUN_AS_NODE|MAKEWORK_DEV_URL)/.test(key)) delete env[key];
// Downloads made from here (npm and NuGet caches) go into that home folder too.
for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
Object.assign(process.env, env);

const projects = loadProjects(args.only ? list(args.only) : null);
const skipped = [];
const notes = [];
if (measure && !canMeasure) notes.push("Measuring reads Linux's /proc, so nothing was measured here.");
if (measure && canMeasure) {
  notes.push("MakeWork is measured as its development build, whose page loads its code unbundled, from the Electron app down (not the Vite server).");
}
const ready = projects.filter((project) => {
  if (!project.missing.length) return true;
  skipped.push(`${project.name}: needs ${project.missing.join(", ")}, which isn't on this computer`);
  return false;
});
const entries = ready.map((project) => ({ project, makework: null, vscode: {} }));

// MakeWork downloads its servers into the cache once; VS Code's servers profile runs the same programs.
const tools = createCodeTools({
  baseDir: path.join(cache, "work", "code-tools"), serversDir: path.join(cache, "language-servers"),
  findContent: async () => null, spawn, loadPty: async () => null,
});
const servers = {};
for (const id of new Set(ready.map((project) => serverOf[project.id]).filter(Boolean))) {
  const known = (await tools.installedServers()).find((server) => server.id === id);
  if (!known) continue;
  if (!known.size && !known.found) {
    log(`Language servers: installing ${known.from}`);
    try {
      await tools.installServer(id);
    } catch (e) {
      notes.push(`MakeWork's ${id} server didn't install: ${e.message}`);
    }
  }
}
for (const server of await tools.installedServers()) {
  if (server.size) servers[server.id] = path.join(cache, "language-servers", server.id);
  if (server.found) notes.push(`MakeWork runs ${server.found} for ${server.label} (found on PATH).`);
}
if (servers.c) servers.c = path.join(servers.c, "bin", "clangd");
if (servers.csharp) servers.csharp = path.join(servers.csharp, "csharp-ls");

// Measuring, each project gets an app of its own, as each gets a VS Code of its own: servers and views kept from the
// projects before would be counted otherwise.
const roundsOf = (list) => (options.measure ? list.map((entry) => [entry]) : [list]);

if (editors.includes("makework")) {
  for (const round of roundsOf(entries)) {
    log("MakeWork: starting the development app");
    let app;
    try {
      app = await startMakework({ cache, env, log });
      const channels = [];
      for (const entry of round) {
        entry.channel = await addProject(app.page, entry.project);
        if (serverOf[entry.project.id]) channels.push({ ...entry.channel, serverId: serverOf[entry.project.id] });
      }
      approveServers(app.profile, channels);
      for (const entry of round) {
        log(`MakeWork: ${entry.project.name}`);
        try {
          entry.makework = await probeInMakework({ page: app.page, pid: app.pid, project: entry.project, channel: entry.channel, env, options, log });
        } catch (e) {
          entry.makework = { error: e.message };
          log(`MakeWork: ${entry.project.name} failed: ${e.message}`);
        }
      }
    } catch (e) {
      notes.push(`MakeWork didn't run (${round.map((entry) => entry.project.name).join(", ")}): ${e.message}`);
      log(`MakeWork didn't run: ${e.message}`);
    } finally {
      await app?.stop();
    }
  }
}

// Languages without a language server are the ones the page handles itself, so the web app has them too.
const inPage = entries.filter((entry) => !serverOf[entry.project.id]);
if (editors.includes("web") && inPage.length) {
  // The web app isn't measured: one app for all.
  for (const round of [inPage]) {
    log("MakeWork on the web: starting the development web app");
    let app;
    try {
      app = await startMakework({ cache, env, log, web: true });
      for (const entry of round) entry.webChannel = await addProject(app.page, entry.project);
      for (const entry of round) {
        log(`MakeWork on the web: ${entry.project.name}`);
        try {
          entry.web = await probeInMakework({ page: app.page, pid: app.pid, web: true, project: entry.project, channel: entry.webChannel, env, options, log });
        } catch (e) {
          entry.web = { error: e.message };
          log(`MakeWork on the web: ${entry.project.name} failed: ${e.message}`);
        }
      }
    } catch (e) {
      notes.push(`MakeWork on the web didn't run (${round.map((entry) => entry.project.name).join(", ")}): ${e.message}`);
      log(`MakeWork on the web didn't run: ${e.message}`);
    } finally {
      await app?.stop();
    }
  }
}

if (editors.includes("vscode")) {
  const program = findVscode(args.vscode);
  if (!program) notes.push("VS Code wasn't found: install it, or pass --vscode=<its program>.");
  for (const profile of program ? profileNames : []) {
    const covered = entries.filter((entry) => profiles[profile][entry.project.id]);
    if (!covered.length) continue;
    prepareProfile({ program, cache, profile, languages: covered.map((entry) => entry.project.id), env, servers, log });
    for (const entry of covered) {
      log(`VS Code (${profile}): ${entry.project.name}`);
      try {
        entry.vscode[profile] = (await probeInVscode({ program, cache, profile, project: entry.project, env, options, log })) ?? { error: "it wrote no answers" };
      } catch (e) {
        entry.vscode[profile] = { error: e.message };
        log(`VS Code (${profile}): ${entry.project.name} failed: ${e.message}`);
      }
    }
  }
}

const out = path.join(cache, "reports", started.toISOString().slice(0, 19).replaceAll(":", "-"));
mkdirSync(out, { recursive: true });
const { text, tally } = writeReport({ entries, skipped, started, notes });
writeFileSync(path.join(out, "report.md"), text);
writeFileSync(path.join(out, "results.json"), JSON.stringify(entries.map(({ project, ...rest }) => ({ project: project.id, ...rest })), null, 1));
console.log(["", ...tally, ...skipped.map((line) => `Skipped ${line}`), ...notes, "", `Report: ${path.join(out, "report.md")}`].join("\n"));
