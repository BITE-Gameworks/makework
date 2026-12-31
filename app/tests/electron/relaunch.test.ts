import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { forgetOtherAppImage, relaunch, restartNow, startAfterExit } from "../../electron/relaunch.js";

function fakeApp() {
  const quit: (() => void)[] = [];
  return { relaunch: vi.fn(), exit: vi.fn(), once: vi.fn((_event: "quit", listener: () => void) => quit.push(listener)), quit: () => quit.forEach((f) => f()) };
}

describe("starting the app again", () => {
  it("starts an AppImage itself, once, when the app quits", () => {
    const app = fakeApp();
    const start = vi.fn();
    const options = { env: { APPIMAGE: "/apps/MakeWork.AppImage" }, start };
    relaunch(app, ["--first"], options);
    relaunch(app, ["--second"], options);
    expect(start).not.toHaveBeenCalled();
    app.quit();
    expect(start.mock.calls).toEqual([["/apps/MakeWork.AppImage", ["--second"]]]);
    expect(app.relaunch).not.toHaveBeenCalled();
  });

  it("leaves other installs to Electron", () => {
    const app = fakeApp();
    const start = vi.fn();
    relaunch(app, ["--a"], { env: {}, start });
    restartNow(app, ["--b"], { env: {}, start });
    expect(app.relaunch.mock.calls).toEqual([[{ args: ["--a"] }], [{ args: ["--b"] }]]);
    expect(app.exit).toHaveBeenCalledWith(0);
    expect(start).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")("waits for the old copy to end, and keeps arguments whole", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "relaunch-"));
    const made = path.join(folder, "a file $HOME");
    const old = spawn("sleep", ["30"]);
    try {
      startAfterExit("touch", [made], old.pid);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(existsSync(made)).toBe(false);
      old.kill();
      await vi.waitFor(() => expect(existsSync(made)).toBe(true), { timeout: 3000 });
    } finally {
      old.kill();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("an AppImage this app was started by", () => {
  const left = (env: Record<string, string | undefined>, exe: string) => {
    forgetOtherAppImage({ env, exe });
    return env.APPIMAGE;
  };

  it("isn't taken for this app's own file", () => {
    const godot = { APPIMAGE: "/apps/Godot.AppImage", APPDIR: "/tmp/.mount_Godot1" };
    expect(left({ ...godot }, "/opt/MakeWork/makework")).toBeUndefined();
    expect(left({ ...godot }, "/tmp/.mount_Godot12/makework")).toBeUndefined();
  });

  it.runIf(process.platform !== "win32")("is told from this one's, which runs from its mount, also through a link", () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mw-appimage-")));
    mkdirSync(path.join(dir, ".mount_Make"));
    symlinkSync(dir, `${dir}-link`);
    const own = { APPIMAGE: "/apps/MakeWork.AppImage" };
    expect(left({ ...own, APPDIR: path.join(dir, ".mount_Make") }, path.join(dir, ".mount_Make", "makework"))).toBe(own.APPIMAGE);
    expect(left({ ...own, APPDIR: path.join(`${dir}-link`, ".mount_Make") }, path.join(dir, ".mount_Make", "makework"))).toBe(own.APPIMAGE);
    // A runtime that doesn't say where it is mounted.
    expect(left({ ...own }, "/tmp/appimage_extracted_1/makework")).toBe(own.APPIMAGE);
    rmSync(`${dir}-link`);
    rmSync(dir, { recursive: true });
  });
});
