// Packs the node for Linux with everything it runs on, into dist-node-pack/makework-node-linux-<arch>.tar.gz
// (release.yml): the build in dist-node with its packages installed, mediasoup's call worker built for old glibc
// (scripts/mediasoup-worker.sh), Node.js itself, and the installer from resources/node. Nothing is fetched on the
// node's computer (decision 0043). Run `npm run build:node` first.
//   node scripts/pack-node.mjs --arch x64 [--worker path/to/mediasoup-worker]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain } from "./isMain.mjs";

// The Node.js the archives carry: the LTS CI builds and tests with. Each pack takes its newest release, so every
// MakeWork release brings Node's security fixes along.
export const runtimeMajor = 24;
export const archs = ["x64", "arm64"];
const runtimeBase = "https://nodejs.org/dist";

// Where mediasoup looks for its worker, inside node_modules/mediasoup. The rest of its worker folder is the source a
// local build would compile.
export const workerPath = "worker/out/Release/mediasoup-worker";

const executables = ["makework-node", "install.sh"];

/**
 * The node's package.json with its packages at the versions in app's package-lock.json: the call worker is built
 * from that mediasoup (scripts/mediasoup-worker.sh), and its JavaScript side must be the same version.
 */
export function pinnedPackage(pkg, lock) {
  const dependencies = Object.fromEntries(Object.entries(pkg.dependencies).map(([name, spec]) => {
    if (spec.startsWith("file:")) return [name, spec];
    const locked = lock.packages[`node_modules/${name}`]?.version;
    if (!locked) throw new Error(`${name} isn't in package-lock.json.`);
    return [name, locked];
  }));
  return { ...pkg, dependencies };
}

/** The newest Node.js `major` release in nodejs.org's index.json. */
export function newestRuntime(index, major = runtimeMajor) {
  const parts = (version) => version.slice(1).split(".").map(Number);
  const releases = index.map((r) => r.version).filter((v) => parts(v)[0] === major);
  if (releases.length === 0) throw new Error(`nodejs.org lists no Node.js ${major} release.`);
  return releases.sort((a, b) => {
    const [x, y] = [parts(a), parts(b)];
    return y[1] - x[1] || y[2] - x[2];
  })[0];
}

/** Node.js's Linux build for a version and architecture. */
export const runtimeFile = (version, arch) => `node-${version}-linux-${arch}.tar.xz`;

/** The SHA-256 that SHASUMS256.txt gives for `file`. */
export function expectedHash(shasums, file) {
  for (const line of shasums.split("\n")) {
    const [hash, name] = line.trim().split(/\s+/);
    if (name === file && /^[0-9a-f]{64}$/.test(hash)) return hash;
  }
  throw new Error(`SHASUMS256.txt has no hash for ${file}.`);
}

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
  return Buffer.from(await response.arrayBuffer());
}

async function fetchRuntime(arch, cache) {
  const version = newestRuntime(JSON.parse((await download(`${runtimeBase}/index.json`)).toString()));
  const file = runtimeFile(version, arch);
  const hash = expectedHash((await download(`${runtimeBase}/${version}/SHASUMS256.txt`)).toString(), file);
  const cached = new URL(file, cache);
  if (!existsSync(cached) || createHash("sha256").update(readFileSync(cached)).digest("hex") !== hash) {
    const body = await download(`${runtimeBase}/${version}/${file}`);
    if (createHash("sha256").update(body).digest("hex") !== hash) throw new Error(`${file} doesn't match its SHA-256.`);
    mkdirSync(cache, { recursive: true });
    writeFileSync(cached, body);
  }
  return { version, archive: fileURLToPath(cached), folder: file.replace(/\.tar\.xz$/, "") };
}

const app = new URL("../", import.meta.url);
const output = new URL("dist-node-pack/", app);

async function pack(arch, worker) {
  const built = new URL("dist-node/", app);
  if (!existsSync(new URL("makework-node.mjs", built))) throw new Error("Run `npm run build:node` first.");
  const stage = new URL(`stage-${arch}/`, output);
  const root = new URL("makework-node/", stage);
  rmSync(stage, { recursive: true, force: true });
  cpSync(built, root, { recursive: true });
  const pkgFile = new URL("package.json", root);
  const lock = JSON.parse(readFileSync(new URL("package-lock.json", app), "utf8"));
  writeFileSync(pkgFile, `${JSON.stringify(pinnedPackage(JSON.parse(readFileSync(pkgFile, "utf8")), lock), null, 2)}\n`);

  // No install scripts: mediasoup's would fetch its own worker. `--install-links` copies the vendor/ stand-ins in.
  execFileSync("npm", ["install", "--omit=dev", "--ignore-scripts", "--install-links", "--no-audit", "--no-fund"], {
    cwd: root, stdio: "inherit",
  });
  const mediasoup = new URL("node_modules/mediasoup/", root);
  rmSync(new URL("worker/", mediasoup), { recursive: true });
  mkdirSync(new URL("worker/out/Release/", mediasoup), { recursive: true });
  cpSync(worker, new URL(workerPath, mediasoup));
  chmodSync(new URL(workerPath, mediasoup), 0o755);

  const runtime = await fetchRuntime(arch, new URL("cache/", output));
  const unpacked = new URL("runtime-unpacked/", stage);
  mkdirSync(unpacked);
  execFileSync("tar", ["-xJf", runtime.archive, "-C", fileURLToPath(unpacked),
    `${runtime.folder}/bin/node`, `${runtime.folder}/LICENSE`]);
  mkdirSync(new URL("runtime/", root));
  cpSync(new URL(`${runtime.folder}/bin/node`, unpacked), new URL("runtime/node", root));
  cpSync(new URL(`${runtime.folder}/LICENSE`, unpacked), new URL("runtime/LICENSE", root));
  rmSync(unpacked, { recursive: true });

  cpSync(new URL("resources/node/", app), root, { recursive: true });
  for (const name of executables) chmodSync(new URL(name, root), 0o755);

  const name = `makework-node-linux-${arch}.tar.gz`;
  execFileSync("tar", ["-czf", fileURLToPath(new URL(name, output)), "--owner=0", "--group=0", "--numeric-owner",
    "-C", fileURLToPath(stage), "makework-node"]);
  rmSync(stage, { recursive: true });
  console.log(`dist-node-pack/${name} (Node.js ${runtime.version})`);
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { arch: { type: "string" }, worker: { type: "string" } } });
  const arch = values.arch ?? process.arch;
  if (!archs.includes(arch)) throw new Error(`--arch is one of ${archs.join(", ")}.`);
  let worker = values.worker;
  if (!worker) {
    if (arch !== process.arch) throw new Error(`Give the ${arch} worker with --worker (scripts/mediasoup-worker.sh).`);
    worker = fileURLToPath(new URL(`node_modules/mediasoup/${workerPath}`, app));
    console.warn("Packing mediasoup's own worker (it needs glibc 2.38): fine for a try, not for a release.");
  }
  await pack(arch, worker);
}
