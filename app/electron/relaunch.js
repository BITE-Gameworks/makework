// Starting the app again once this copy has quit. An AppImage mounts itself with a setuid helper (fusermount), which
// can't work under the no_new_privs flag app.relaunch starts programs with, so AppImages are started by a shell that
// waits for this copy to be gone: until then it holds the single-instance lock.
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { isInside } from "./files.js";

// Forgets an APPIMAGE that isn't this copy's. An AppImage hands its own on to every program it starts, so a game engine
// opening a file here would otherwise be what this app starts again and writes its updates over.
export function forgetOtherAppImage({ env = process.env, exe = process.execPath } = {}) {
  if (!env.APPIMAGE || !env.APPDIR) return;
  let mount = env.APPDIR;
  try {
    mount = realpathSync(mount);
  } catch {
    // Its program has ended.
  }
  if (isInside(mount, exe)) return;
  delete env.APPIMAGE;
  delete env.APPDIR;
}

const waitThenRun = 'i=0; while kill -0 "$0" 2>/dev/null && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done; exec "$@"';

// Runs `file` when the process `pid` has ended, or after 10 seconds.
export function startAfterExit(file, args, pid = process.pid) {
  spawn("/bin/sh", ["-c", waitThenRun, String(pid), file, ...args], { detached: true, stdio: "ignore" }).unref();
}

// Like app.relaunch: takes effect when the app quits, and the last call wins.
let next = null;
export function relaunch(app, args, { env = process.env, start = startAfterExit } = {}) {
  if (!env.APPIMAGE) {
    app.relaunch({ args });
    return;
  }
  if (!next) app.once("quit", () => next());
  next = () => start(env.APPIMAGE, args);
}

// Quits at once and starts again, also before the app is ready, when no quit event comes.
export function restartNow(app, args, { env = process.env, start = startAfterExit } = {}) {
  if (env.APPIMAGE) start(env.APPIMAGE, args);
  else app.relaunch({ args });
  app.exit(0);
}
