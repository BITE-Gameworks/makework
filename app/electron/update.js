// Updating the installed app in place: the release the download page points at, from its GitHub release, checked
// against the digest GitHub keeps for each file. The Windows installer, the AppImage and the deb and rpm packages
// update themselves; macOS (not notarized) and Flatpak keep the download page.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const repo = "BITE-Gameworks/makework";

// How this copy was installed, or null where it can't update itself. `owner` answers which package owns a file.
export async function installKind({ platform = process.platform, env = process.env, exe = process.execPath, owner = packageOwner } = {}) {
  if (platform === "win32") return "nsis";
  if (platform !== "linux" || env.FLATPAK_ID) return null;
  if (env.APPIMAGE) return "appimage";
  return owner(exe);
}

async function packageOwner(file) {
  const quiet = (command, args) => new Promise((resolve) => execFile(command, args, (error) => resolve(!error)));
  if (await quiet("dpkg", ["-S", file])) return "deb";
  if (await quiet("rpm", ["-qf", file])) return "rpm";
  return null;
}

// The release file for an install kind, as the release workflow names it.
export function assetName(kind, version) {
  return {
    nsis: `MakeWork-Setup-${version}.exe`,
    appimage: `MakeWork-${version}.AppImage`,
    deb: `makework_${version}_amd64.deb`,
    rpm: `makework-${version}.x86_64.rpm`,
  }[kind] ?? null;
}

// Downloads `name` of release `version` into a new temporary folder and checks its digest. `fetch` is the main
// process's net.fetch; `onProgress` gets the
// bytes downloaded so far and the file's size (0 when unknown).
export async function download({ version, name, fetch, onProgress, signal }) {
  const release = await fetch(`https://api.github.com/repos/${repo}/releases/tags/v${version}`, { headers: { Accept: "application/vnd.github+json" } });
  if (!release.ok) throw new Error(`The release of version ${version} couldn't be read (${release.status}).`);
  const asset = (await release.json()).assets?.find((a) => a.name === name);
  const digest = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "")?.[1];
  if (!asset || !digest) throw new Error(`Version ${version} has no ${name} to update with.`);

  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "makework-update-"));
  const file = path.join(folder, name);
  try {
    const response = await fetch(asset.browser_download_url, { signal });
    if (!response.ok || !response.body) throw new Error(`Downloading ${name} failed (${response.status}).`);
    const hash = createHash("sha256");
    const out = createWriteStream(file);
    let done = 0;
    for await (const chunk of response.body) {
      hash.update(chunk);
      done += chunk.length;
      onProgress?.({ done, total: asset.size ?? 0 });
      if (!out.write(chunk)) await new Promise((resolve) => out.once("drain", resolve));
    }
    await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())));
    if (hash.digest("hex") !== digest) throw new Error(`The downloaded ${name} doesn't match its release. Try again.`);
    return file;
  } catch (e) {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

const run = (command, args) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { stdio: "ignore" });
  child.on("error", reject);
  child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${command} ended with code ${code}.`))));
});

// Installs a downloaded file. Returns what is left to do as the app quits: the Windows installer can't replace the
// running app, so it starts then and opens the new version itself (--force-run); the others are in place already and
// only need a restart.
export async function install(kind, file, { env = process.env } = {}) {
  switch (kind) {
    case "nsis":
      return { onQuit: () => spawn(file, ["/S", "--updated", "--force-run"], { detached: true, stdio: "ignore" }).unref(), relaunch: false };
    case "appimage": {
      // Beside the running file, then renamed over it: the running copy keeps its open file until it quits.
      const target = env.APPIMAGE;
      const next = `${target}.update`;
      await fs.copyFile(file, next);
      await fs.chmod(next, 0o755);
      await fs.rename(next, target);
      return { relaunch: true, execPath: target };
    }
    case "deb":
    case "rpm":
      // pkexec asks for the system password; a cancelled prompt ends with code 126 or 127.
      try {
        await run("pkexec", kind === "deb" ? ["apt-get", "install", "-y", file] : ["rpm", "-U", file]);
      } catch (e) {
        throw new Error(/code 12[67]/.test(String(e)) ? "The update needs your system password to install." : `Installing the update failed: ${e.message}`);
      }
      return { relaunch: true };
    default:
      throw new Error("This copy of MakeWork updates from the download page.");
  }
}
