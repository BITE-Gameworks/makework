// Packs the AI Node (docs/ai.md) with Node.js for one system, into dist-ainode-pack/: makework-ai-<os>-<arch>.tar.gz,
// or .zip for Windows. The build has no packages of its own, so a pack is the bundle, Node.js and the launchers from
// resources/ainode. Run `npm run build:ainode` first.
//   node scripts/pack-ainode.mjs [--os linux|darwin|win] [--arch x64|arm64]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain } from "./isMain.mjs";
import { expectedHash, newestRuntime } from "./pack-node.mjs";

export const targets = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win-x64", "win-arm64"];
const runtimeBase = "https://nodejs.org/dist";

/** Node.js's archive for a system, and where its program is inside. */
export function runtimeOf(version, os, arch) {
  const folder = `node-${version}-${os}-${arch}`;
  if (os === "win") return { file: `${folder}.zip`, folder, program: `${folder}/node.exe`, license: `${folder}/LICENSE` };
  const file = os === "linux" ? `${folder}.tar.xz` : `${folder}.tar.gz`;
  return { file, folder, program: `${folder}/bin/node`, license: `${folder}/LICENSE` };
}

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
  return Buffer.from(await response.arrayBuffer());
}

const app = new URL("../", import.meta.url);
const output = new URL("dist-ainode-pack/", app);

async function fetchRuntime(os, arch) {
  const version = newestRuntime(JSON.parse((await download(`${runtimeBase}/index.json`)).toString()));
  const runtime = runtimeOf(version, os, arch);
  const hash = expectedHash((await download(`${runtimeBase}/${version}/SHASUMS256.txt`)).toString(), runtime.file);
  const cached = new URL(`cache/${runtime.file}`, output);
  if (!existsSync(cached) || createHash("sha256").update(readFileSync(cached)).digest("hex") !== hash) {
    const body = await download(`${runtimeBase}/${version}/${runtime.file}`);
    if (createHash("sha256").update(body).digest("hex") !== hash) throw new Error(`${runtime.file} doesn't match its SHA-256.`);
    mkdirSync(new URL("cache/", output), { recursive: true });
    writeFileSync(cached, body);
  }
  return { version, archive: fileURLToPath(cached), ...runtime };
}

async function pack(os, arch) {
  const built = new URL("dist-ainode/makework-ai.mjs", app);
  if (!existsSync(built)) throw new Error("Run `npm run build:ainode` first.");
  const stage = new URL(`stage-${os}-${arch}/`, output);
  const root = new URL("makework-ai/", stage);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(new URL("runtime/", root), { recursive: true });
  cpSync(built, new URL("makework-ai.mjs", root));

  const runtime = await fetchRuntime(os, arch);
  const unpacked = fileURLToPath(new URL("runtime-unpacked/", stage));
  mkdirSync(unpacked);
  if (os === "win") execFileSync("unzip", ["-q", runtime.archive, runtime.program, runtime.license, "-d", unpacked]);
  else execFileSync("tar", ["-xf", runtime.archive, "-C", unpacked, runtime.program, runtime.license]);
  const program = os === "win" ? "node.exe" : "node";
  cpSync(`${unpacked}/${runtime.program}`, new URL(`runtime/${program}`, root));
  cpSync(`${unpacked}/${runtime.license}`, new URL("runtime/LICENSE", root));
  rmSync(unpacked, { recursive: true });

  cpSync(new URL("resources/ainode/README.md", app), new URL("README.md", root));
  if (os === "win") cpSync(new URL("resources/ainode/makework-ai.cmd", app), new URL("makework-ai.cmd", root));
  else {
    cpSync(new URL("resources/ainode/makework-ai", app), new URL("makework-ai", root));
    chmodSync(new URL("makework-ai", root), 0o755);
    chmodSync(new URL(`runtime/${program}`, root), 0o755);
  }
  // Servers run it in Docker, built from the pack itself.
  if (os === "linux") cpSync(new URL("resources/ainode/docker/", app), new URL("docker/", root), { recursive: true });

  const name = `makework-ai-${os}-${arch}.${os === "win" ? "zip" : "tar.gz"}`;
  const target = fileURLToPath(new URL(name, output));
  rmSync(target, { force: true });
  if (os === "win") execFileSync("zip", ["-qr", target, "makework-ai"], { cwd: fileURLToPath(stage) });
  else execFileSync("tar", ["-czf", target, "--owner=0", "--group=0", "--numeric-owner", "-C", fileURLToPath(stage), "makework-ai"]);
  rmSync(stage, { recursive: true });
  console.log(`dist-ainode-pack/${name} (Node.js ${runtime.version})`);
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { os: { type: "string" }, arch: { type: "string" } } });
  const os = values.os ?? (process.platform === "win32" ? "win" : process.platform);
  const arch = values.arch ?? process.arch;
  if (!targets.includes(`${os}-${arch}`)) throw new Error(`--os and --arch make one of ${targets.join(", ")}.`);
  await pack(os, arch);
}
