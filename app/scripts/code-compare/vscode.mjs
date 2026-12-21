// VS Code's side: an installed VS Code run with a profile and extensions folder of its own in the cache (the
// user's own VS Code setup is never read or changed). The probe extension (vscode-probe/) asks the questions.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canMeasure, settle, startSampling, summarize } from "./measure.mjs";
import { onPath, placeProject } from "./projects.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

// The extensions VS Code suggests for each language ("default"), and those for the servers MakeWork runs where
// VS Code's suggestion uses another ("servers"). TypeScript, JavaScript, HTML, CSS and JSON are built in.
export const profiles = {
  default: {
    python: ["ms-python.python"], rust: ["rust-lang.rust-analyzer"], c: ["ms-vscode.cpptools"], cpp: ["ms-vscode.cpptools"],
    csharp: ["ms-dotnettools.csharp"], shell: ["mads-hartmann.bash-ide-vscode"], go: ["golang.go"], java: ["redhat.java"],
    typescript: [], javascript: [], web: [],
  },
  servers: {
    python: ["ms-pyright.pyright"], c: ["llvm-vs-code-extensions.vscode-clangd"], cpp: ["llvm-vs-code-extensions.vscode-clangd"],
    csharp: ["vytautassurvila.csharp-ls"],
  },
};

const baseSettings = {
  "workbench.startupEditor": "none", "security.workspace.trust.enabled": false, "telemetry.telemetryLevel": "off",
  "update.mode": "none", "extensions.autoUpdate": false, "extensions.autoCheckUpdates": false,
  "extensions.ignoreRecommendations": true, "workbench.enableExperiments": false, "workbench.tips.enabled": false,
  "window.restoreWindows": "none", "git.enabled": false, "chat.disableAIFeatures": true, "redhat.telemetry.enabled": false,
};

// The servers profile runs the very programs MakeWork downloaded, where the extension lets it choose.
const serverSettings = (servers) => ({
  ...(servers.c ? { "clangd.path": servers.c, "clangd.checkUpdates": false, "clangd.detectExtensionConflicts": false } : {}),
  ...(servers.csharp ? { "csharp-ls.csharp-ls-executable": servers.csharp } : {}),
});

export function findVscode(given) {
  if (given) return given;
  const cli = onPath("code");
  if (!cli) return null;
  // The command line tool is a script in bin/ next to the program itself (Linux).
  const program = path.resolve(path.dirname(realpathSync(cli)), "..", "code");
  return existsSync(program) ? program : null;
}

const vscodeVersion = (program) => {
  try {
    const product = JSON.parse(readFileSync(path.join(path.dirname(program), "resources", "app", "package.json"), "utf8"));
    const ts = JSON.parse(readFileSync(path.join(path.dirname(program), "resources", "app", "extensions", "node_modules", "typescript", "package.json"), "utf8"));
    return { version: product.version, typescript: ts.version };
  } catch {
    return { version: "unknown", typescript: "unknown" };
  }
};

function installed(extensionsDir) {
  try {
    return new Set(JSON.parse(readFileSync(path.join(extensionsDir, "extensions.json"), "utf8")).map((entry) => entry.identifier.id.toLowerCase()));
  } catch {
    return new Set();
  }
}

const profileDirs = (cache, profile) => ({
  userDir: path.join(cache, "vscode", profile, "user"), extensionsDir: path.join(cache, "vscode", profile, "extensions"),
});

export function prepareProfile({ program, cache, profile, languages, env, servers, log }) {
  const { userDir, extensionsDir } = profileDirs(cache, profile);
  mkdirSync(path.join(userDir, "User"), { recursive: true });
  mkdirSync(extensionsDir, { recursive: true });
  const wanted = [...new Set(languages.flatMap((language) => profiles[profile][language] ?? []))];
  const have = installed(extensionsDir);
  const cli = path.join(path.dirname(program), "bin", "code");
  for (const id of wanted.filter((each) => !have.has(each.toLowerCase()))) {
    log(`VS Code (${profile}): installing ${id}`);
    const result = spawnSync(cli, [`--user-data-dir=${userDir}`, `--extensions-dir=${extensionsDir}`, "--install-extension", id], { env, encoding: "utf8", timeout: 600_000 });
    if (result.status !== 0) log(`  failed: ${(result.stderr || result.stdout).trim().split("\n").at(-1)}`);
  }
  const settings = { ...baseSettings, ...(profile === "servers" ? serverSettings(servers) : {}) };
  writeFileSync(path.join(userDir, "User", "settings.json"), JSON.stringify(settings, null, 2));
  return { userDir, extensionsDir };
}

// Probes one project in a VS Code window; resolves with its answers, or null when VS Code gave none in time.
export async function probeInVscode({ program, cache, profile, project, env, options, log }) {
  const { userDir, extensionsDir } = profileDirs(cache, profile);
  const root = path.join(cache, "work", `vscode-${profile}`, project.id);
  placeProject(project, root, env);
  const jobDir = path.join(cache, "work", "jobs");
  mkdirSync(jobDir, { recursive: true });
  const job = {
    root: realpathSync(root), files: project.files, options,
    out: path.join(jobDir, `vscode-${profile}-${project.id}.json`), log: path.join(jobDir, `vscode-${profile}-${project.id}.log`),
    // Measuring: the runner writes `ready` when its questions are done, and starts once `go` is there.
    ready: path.join(jobDir, `vscode-${profile}-${project.id}.ready`), go: path.join(jobDir, `vscode-${profile}-${project.id}.go`),
  };
  rmSync(job.ready, { force: true });
  rmSync(job.go, { force: true });
  writeFileSync(job.log, "");
  writeFileSync(job.out, "");
  const jobFile = path.join(jobDir, `vscode-${profile}-${project.id}.job.json`);
  writeFileSync(jobFile, JSON.stringify(job));
  const probe = path.join(here, "vscode-probe");
  const args = [
    job.root, `--user-data-dir=${userDir}`, `--extensions-dir=${extensionsDir}`, `--extensionDevelopmentPath=${probe}`,
    `--extensionTestsPath=${path.join(probe, "runner.js")}`, "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes",
    "--disable-telemetry", "--new-window",
  ];
  const child = spawn(program, args, { env: { ...env, CODE_COMPARE_JOB: jobFile }, stdio: "ignore" });
  // The runner says when it coded and waited; the samples of those times are cut out afterwards. It starts once VS
  // Code has gone quiet after its questions.
  const sampler = options.measure && canMeasure ? startSampling(child.pid) : null;
  let running = true;
  if (sampler) {
    void (async () => {
      while (running && !existsSync(job.ready)) await new Promise((resolve) => setTimeout(resolve, 250));
      if (!running) return;
      if (!(await settle(child.pid))) log(`VS Code (${profile}) ${project.id}: still busy after two minutes, measured anyway`);
      writeFileSync(job.go, "");
    })();
  }
  const started = Date.now();
  // Measuring adds the wait for quiet (two minutes at most), coding, a pause and waiting.
  const measuring = options.measure ? 150_000 + options.measure.seconds * 2_000 + 30_000 : 0;
  const limit = project.files.length * (options.timeout * 2 + 60_000) + 60_000 + measuring;
  const exited = new Promise((resolve) => child.on("exit", resolve));
  let limitTimer;
  const timedOut = await Promise.race([exited.then(() => false), new Promise((resolve) => (limitTimer = setTimeout(() => resolve(true), limit)))]);
  clearTimeout(limitTimer);
  if (timedOut) {
    log(`VS Code (${profile}) ${project.id}: no answer after ${Math.round(limit / 1000)} s, stopping it`);
    child.kill("SIGKILL");
  }
  running = false;
  const samples = sampler?.stop();
  for (const line of readFileSync(job.log, "utf8").split("\n").filter(Boolean)) log(`VS Code (${profile}) ${project.id}: ${line}`);
  const text = readFileSync(job.out, "utf8");
  if (!text) return null;
  const result = JSON.parse(text);
  const { version, typescript } = vscodeVersion(program);
  // The extensions of the project's language (and the ones they bring along from the same publisher).
  const publishers = new Set((profiles[profile][project.id] ?? []).map((id) => id.split(".")[0].toLowerCase()));
  const extensions = result.extensions.filter((entry) => publishers.has(entry.split(".")[0].toLowerCase()));
  const builtIn = ["typescript", "javascript"].includes(project.id);
  const resources = samples && result.phases ? Object.fromEntries(result.phases.map((phase) => [phase.name, summarize(samples, phase.from, phase.to)])) : undefined;
  return { ...result, resources, extensions, editor: `VS Code ${version}`, typescript: builtIn ? typescript : undefined, profile, seconds: Math.round((Date.now() - started) / 1000) };
}
