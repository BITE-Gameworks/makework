// Data folders that may be on a drive that goes away (an external disk unplugged, a share unmounted): whether one is
// there, and hearing when it leaves and comes back. Used by the desktop app and by both kinds of node.
import { stat } from "node:fs/promises";

// A disconnected network drive can keep a stat waiting for minutes.
const answerWithinMs = 5000;

/** Whether `file` (one that is always in the folder) can be reached now. */
export async function reachable(file) {
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(resolve, answerWithinMs, false)));
  try {
    return await Promise.race([stat(file).then(() => true, () => false), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Looks at `file` every `everyMs` and calls `onLost` when it goes and `onBack` when it returns. Returns how to stop. */
export function watchReachable(file, { onLost, onBack, everyMs = 3000, here = true }) {
  let last = here;
  let looking = false;
  let stopped = false;
  const timer = setInterval(async () => {
    if (looking) return;
    looking = true;
    const now = await reachable(file);
    looking = false;
    if (now === last || stopped) return;
    last = now;
    if (now) onBack?.();
    else onLost?.();
  }, everyMs);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
