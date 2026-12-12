import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNodeFolders, mountPoints } from "../../electron/nodeFolders.js";

describe("node folders", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "node-folders-"));
    vi.stubEnv("MAKEWORK_NODE_DATA", join(root, "home"));
    mkdirSync(join(root, "home", "content"), { recursive: true });
    mkdirSync(join(root, "drive"));
    writeFileSync(join(root, "home", "key.json"), "key");
    writeFileSync(join(root, "home", "content", "a"), "file");
    symlinkSync("a", join(root, "home", "content", "link"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  const folders = () => createNodeFolders(join(root, "app", "node-folders.json"));

  it("move a node's data to a drive and back, and remember where it is", async () => {
    const sizes: number[] = [];
    expect(await folders().moveTo("node", join(root, "drive"), (done, total) => sizes.push(done, total))).toEqual({ moved: true, found: false });
    const at = join(root, "drive", "MakeWork Node");
    expect(readFileSync(join(at, "content", "link"), "utf8")).toBe("file");
    expect(existsSync(join(root, "home"))).toBe(false);
    expect(sizes.slice(-2)).toEqual([7, 7]);
    expect(await folders().get("node")).toMatchObject({ dir: at, chosen: true });
    await folders().moveTo("node", null);
    expect(readFileSync(join(root, "home", "key.json"), "utf8")).toBe("key");
    expect(await folders().get("node")).toMatchObject({ dir: join(root, "home"), chosen: false });
  });

  it("use a node already at the new place, leaving both as they are", async () => {
    mkdirSync(join(root, "drive", "MakeWork Node"));
    writeFileSync(join(root, "drive", "MakeWork Node", "key.json"), "other");
    expect(await folders().moveTo("node", join(root, "drive"))).toEqual({ moved: false, found: true });
    expect(readFileSync(join(root, "drive", "MakeWork Node", "key.json"), "utf8")).toBe("other");
    expect(readFileSync(join(root, "home", "key.json"), "utf8")).toBe("key");
  });

  it("know when the drive is away, and don't move from it then", async () => {
    await folders().moveTo("node", join(root, "drive"));
    expect(await folders().here("node")).toBe(true);
    // An empty mount point stays behind.
    rmSync(join(root, "drive"), { recursive: true });
    mkdirSync(join(root, "drive"));
    expect(await folders().here("node")).toBe(false);
    await expect(folders().moveTo("node", null)).rejects.toThrow(/Connect the drive/);
  });

  it("find real drives among the mounts", () => {
    expect(mountPoints([
      "/dev/nvme0n1p2 / ext4 rw 0 0", "proc /proc proc rw 0 0", "/dev/nvme0n1p1 /boot/efi vfat rw 0 0", "/dev/loop3 /snap/core squashfs ro 0 0",
      "/dev/sda1 /media/me/My\\040Disk ext4 rw 0 0", "/dev/sda1 /mnt/again ext4 rw 0 0", "nas:/data /mnt/nas nfs4 rw 0 0",
    ].join("\n"))).toEqual(["/", "/media/me/My Disk", "/mnt/nas"]);
  });
});
