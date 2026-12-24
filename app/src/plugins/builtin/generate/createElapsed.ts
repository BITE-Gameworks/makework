// How long something has been worked on, as "1:05", counted while it shows.
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";

export function createElapsed(since: Accessor<number | undefined>, shown: Accessor<boolean>): Accessor<string> {
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (since() === undefined || !shown()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  return () => {
    const passed = Math.max(0, Math.round((now() - (since() ?? now())) / 1000));
    return `${Math.floor(passed / 60)}:${String(passed % 60).padStart(2, "0")}`;
  };
}
