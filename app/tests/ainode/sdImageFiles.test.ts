import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { imageBuildName, installSdImage, UnusableImage, unpackLayer, wantedFile } from "../../src/ainode/sdImageFiles";

const lib = "usr/local/cuda-12.6/targets/x86_64-linux/lib";
const revision = "org.opencontainers.image.revision";
const commit = (digit: string) => digit.repeat(40);
const { signal } = new AbortController();
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sd-image-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

async function layer(files: Record<string, string>, links: Record<string, string> = {}): Promise<Buffer> {
  const root = await mkdtemp(join(dir, "layer-"));
  for (const path of [...Object.keys(files), ...Object.keys(links)]) await mkdir(dirname(join(root, path)), { recursive: true });
  for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text, { mode: 0o755 });
  for (const [path, to] of Object.entries(links)) await symlink(to, join(root, path));
  execFileSync("tar", ["-czf", `${root}.tgz`, "-C", root, "."]);
  return readFile(`${root}.tgz`);
}

const digestOf = (data: Buffer) => `sha256:${createHash("sha256").update(data).digest("hex")}`;

// Answers like the registry for an image of `layers`; returns the layers that were downloaded.
function registry(layers: Buffer[], build: string): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname === "/token") return Response.json({ token: "t" });
    if (pathname.endsWith("/manifests/master-cuda")) return Response.json({ manifests: [{ digest: "sha256:own", platform: { os: "linux", architecture: "amd64" } }] });
    if (pathname.endsWith("/manifests/sha256:own")) return Response.json({ config: { digest: "sha256:config" }, layers: layers.map((l) => ({ digest: digestOf(l), size: l.length })) });
    if (pathname.endsWith("/blobs/sha256:config")) return Response.json({ config: { Labels: { [revision]: build } } });
    const found = layers.find((l) => pathname.endsWith(digestOf(l)))!;
    asked.push(digestOf(found));
    return new Response(new Uint8Array(found));
  });
  return asked;
}

const program = (says: string) => `#!/bin/sh\necho '${says}'\n`;
const install = (current: string | null = null) => installSdImage(dir, "cuda12", "sd-server", current, () => {}, signal);

describe.runIf(process.platform === "linux")("stable-diffusion.cpp's CUDA image", () => {
  it("takes the program's folder and the libraries it needs", () => {
    expect(["sd.cpp/bin/sd-server", "./sd.cpp/bin/libggml-cuda.so", `${lib}/libcublasLt.so.12.6.4.1`, "usr/lib/x86_64-linux-gnu/libnccl.so.2"].every(wantedFile)).toBe(true);
    expect(["sd-server", "sd.cpp/bin/", "usr/lib/x86_64-linux-gnu/libc.so.6", `${lib}/libnppc.so.12`, "usr/share/doc/libcublas.so.txt"].some(wantedFile)).toBe(false);
  });

  it("names the build by its commit", () => {
    expect(imageBuildName({ [revision]: "0bd8aa965c244b32975ad49572f1e6322f5ec0c0" })).toBe("master-0bd8aa9");
    expect(() => imageBuildName({})).toThrow(UnusableImage);
  });

  it("puts a layer's files side by side and keeps their links", async () => {
    const archive = join(dir, "a.tgz");
    await writeFile(archive, await layer({ [`${lib}/libcublas.so.12.6`]: "x", "etc/passwd": "no" }, { [`${lib}/libcublas.so.12`]: "libcublas.so.12.6" }));
    const target = join(dir, "out");
    await mkdir(target);
    await unpackLayer(archive, target, signal);
    expect((await readdir(target)).sort()).toEqual(["libcublas.so.12", "libcublas.so.12.6"]);
    expect(await readlink(join(target, "libcublas.so.12"))).toBe("libcublas.so.12.6");
  });

  it("installs, then downloads only what changed in an update", async () => {
    const libraries = await layer({ [`${lib}/libcudart.so.12`]: "cuda" });
    registry([libraries, await layer({ "sd.cpp/bin/sd-server": program("CUDA0 RTX one") })], commit("a"));
    const first = await install();
    expect(first.build).toBe("master-aaaaaaa");

    const newer = await layer({ "sd.cpp/bin/sd-server": program("CUDA0 RTX two") });
    const asked = registry([libraries, newer], commit("b"));
    const second = await install(first.server);
    expect(asked).toEqual([digestOf(newer)]);
    await rm(dirname(first.server), { recursive: true });
    expect(await readFile(join(dirname(second.server), "libcudart.so.12"), "utf8")).toBe("cuda");
    expect(await readFile(second.server, "utf8")).toContain("two");
  });

  it("leaves the installed build alone when the new one finds no card", async () => {
    registry([await layer({ "sd.cpp/bin/sd-server": program("CUDA0 RTX") })], commit("a"));
    const first = await install();
    registry([await layer({ "sd.cpp/bin/sd-server": program("CPU only") })], commit("b"));
    await expect(install(first.server)).rejects.toThrow(UnusableImage);
    expect(await readdir(join(dir, "sd.cpp"))).toEqual(["master-aaaaaaa-cuda12"]);
    expect(await readFile(first.server, "utf8")).toContain("RTX");
  });
});
