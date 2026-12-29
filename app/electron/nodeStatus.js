// A node's status.json: whether the node that wrote it still runs. Used by the desktop app and by the node's `list`.
import { uptime } from "node:os";

/** How often a node writes its status again when nothing in it changed. Rare, so a hard drive can rest. */
export const statusRewriteMs = 3_600_000;
const lateMs = 60_000;

/** Whether the node that wrote `status` runs now. After a restart or a crash another program can have its pid. */
export function nodeRuns(status, now = Date.now(), upMs = uptime() * 1000) {
  const age = now - Number(status?.at ?? 0);
  return age < Math.min(upMs, statusRewriteMs + lateMs) && !!status.pid && processRuns(status.pid);
}

function processRuns(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}
