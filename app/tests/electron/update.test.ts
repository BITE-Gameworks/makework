import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assetName, download, install, installKind } from "../../electron/update.js";

const folders: string[] = [];
const tempFolder = () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "mw-update-test-"));
  folders.push(folder);
  return folder;
};
afterEach(() => folders.splice(0).forEach((f) => rmSync(f, { recursive: true, force: true })));

// A release with one file, served like GitHub's API and download links.
function releaseFetch(name: string, bytes: Uint8Array, digest = createHash("sha256").update(bytes).digest("hex")) {
  return (async (url: string) => {
    if (url.includes("api.github.com"))
      return new Response(JSON.stringify({ assets: [{ name, size: bytes.length, digest: `sha256:${digest}`, browser_download_url: `https://dl/${name}` }] }));
    return new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  }) as unknown as typeof fetch;
}

describe("updating the installed app", () => {
  it("tells how this copy was installed", async () => {
    expect(await installKind({ platform: "win32" })).toBe("nsis");
    expect(await installKind({ platform: "darwin" })).toBe(null);
    expect(await installKind({ platform: "linux", env: { APPIMAGE: "/a/MakeWork.AppImage" } })).toBe("appimage");
    expect(await installKind({ platform: "linux", env: { FLATPAK_ID: "x", APPIMAGE: "y" } })).toBe(null);
    expect(await installKind({ platform: "linux", env: {}, owner: async () => "deb" })).toBe("deb");
    expect(assetName("appimage", "1.2.3")).toBe("MakeWork-1.2.3.AppImage");
  });

  it("downloads a release file and checks it against its digest", async () => {
    const bytes = new TextEncoder().encode("new version");
    const seen: { done: number; total: number }[] = [];
    const file = await download({ version: "1.2.3", name: "x.AppImage", fetch: releaseFetch("x.AppImage", bytes), onProgress: (v) => seen.push(v) });
    folders.push(path.dirname(file));
    expect(readFileSync(file, "utf8")).toBe("new version");
    expect(seen.at(-1)).toEqual({ done: bytes.length, total: bytes.length });
    await expect(download({ version: "1.2.3", name: "x.AppImage", fetch: releaseFetch("x.AppImage", bytes, "0".repeat(64)) })).rejects.toThrow("doesn't match");
  });

  it("puts a new AppImage in place of the running one", async () => {
    const folder = tempFolder();
    const target = path.join(folder, "MakeWork.AppImage");
    const update = path.join(folder, "downloaded");
    writeFileSync(target, "old");
    writeFileSync(update, "new");
    const next = await install("appimage", update, { env: { APPIMAGE: target } });
    expect(next).toEqual({ relaunch: true, execPath: target });
    expect(readFileSync(target, "utf8")).toBe("new");
    if (process.platform !== "win32") expect(statSync(target).mode & 0o111).toBeTruthy();
  });
});
