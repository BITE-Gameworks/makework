// Whether the desktop shows notifications now. On Linux, Electron's own call waits for the notification service with the
// whole app standing still, for up to a minute when it doesn't answer, so the service is asked first from outside.
import { execFile } from "node:child_process";

const service = "org.freedesktop.Notifications";
const waitSeconds = 2;
// How long an answer holds: one that failed is not asked again for every notification.
const holdsMs = { true: 5_000, false: 60_000 };
let asked = null;

// `run`: starts a program like execFile, replaced in tests.
export function noticesAnswer(run = execFile, platform = process.platform, env = process.env) {
  // A Flatpak's notifications go through the portal, not this service.
  if (platform !== "linux" || env.FLATPAK_ID) return Promise.resolve(true);
  if (asked && (asked.answer === undefined || Date.now() - asked.at < holdsMs[asked.answer])) return asked.reply;
  const mine = { at: Date.now(), answer: undefined, reply: null };
  mine.reply = new Promise((resolve) => {
    run("gdbus", ["call", "--session", "--timeout", String(waitSeconds), "--dest", service, "--object-path", "/org/freedesktop/Notifications",
      "--method", `${service}.GetServerInformation`], { timeout: (waitSeconds + 1) * 1000 }, (error) => {
      // Without gdbus nothing is known, so notifications go on as usual.
      mine.answer = !error || error.code === "ENOENT";
      mine.at = Date.now();
      resolve(mine.answer);
    });
  });
  asked = mine;
  return mine.reply;
}
