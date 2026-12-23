// The fixture projects in projects/<name>/: `project/` holds the files an editor opens, `probes.json` what to ask
// about them, and `setup` what a package manager or build would add to the folder (packages in node_modules, a
// virtual environment, compile_commands.json, a restored .NET solution).
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import probing from "./probing.cjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const windows = process.platform === "win32";

export function onPath(command) {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const ext of windows ? [".exe", ".cmd", ".bat"] : [""]) {
      const file = path.join(dir, command + ext);
      try {
        if (statSync(file).isFile()) return file;
      } catch {
        // Not in this folder.
      }
    }
  }
  return null;
}

function filesUnder(dir, prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory()
    ? filesUnder(path.join(dir, entry.name), `${prefix}${entry.name}/`)
    : [`${prefix}${entry.name}`]));
}

export function loadProjects(only) {
  const dir = path.join(here, "projects");
  return readdirSync(dir).filter((name) => !only || only.includes(name)).sort().map((name) => {
    const projectDir = path.join(dir, name);
    const spec = JSON.parse(readFileSync(path.join(projectDir, "probes.json"), "utf8"));
    const source = path.join(projectDir, "project");
    const files = spec.files.map((file) => probing.planFile(readFileSync(path.join(source, file.path), "utf8"), file));
    const missing = (spec.needs ?? []).filter((command) => !onPath(command));
    return { ...spec, id: name, dir: projectDir, source, files, sources: filesUnder(source), missing };
  });
}

// The project's files at `root`, then its setup steps. `env` is the one the editors get.
export function placeProject(project, root, env) {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(path.dirname(root), { recursive: true });
  cpSync(project.source, root, { recursive: true });
  setUp(project, root, env);
}

export function setUp(project, root, env) {
  for (const step of project.setup ?? []) {
    if (step.copy) {
      cpSync(path.join(project.dir, step.copy), path.join(root, step.to), { recursive: true });
    } else if (step.venv) {
      execFileSync(onPath("python3") ?? "python", ["-m", "venv", "--without-pip", step.venv], { cwd: root, env, stdio: "pipe" });
      const lib = path.join(root, step.venv, windows ? "Lib" : "lib");
      const site = windows ? path.join(lib, "site-packages") : path.join(lib, readdirSync(lib).find((name) => name.startsWith("python")), "site-packages");
      cpSync(path.join(project.dir, step.packages), site, { recursive: true });
    } else if (step.compileCommands) {
      const file = path.join(root, step.compileCommands);
      mkdirSync(path.dirname(file), { recursive: true });
      const args = step.args.map((arg) => arg.replaceAll("{root}", root));
      const commands = step.sources.map((source) => ({ directory: root, file: path.join(root, source), arguments: [step.compiler, ...args, "-c", source] }));
      writeFileSync(file, JSON.stringify(commands, null, 2));
    } else if (step.run) {
      execFileSync(onPath(step.run[0]) ?? step.run[0], step.run.slice(1), { cwd: root, env, stdio: "pipe" });
    }
  }
}

export const isPlaced = (root, project) => project.sources.every((file) => existsSync(path.join(root, file)));
