// What the node logs about its own health, only when something is wrong: its event loop running late (everything it
// does for every member waits then), and connections to peers that WebRTC gives up on.
import { monitorEventLoopDelay } from "node:perf_hooks";

const checkEveryMs = 10_000;
// Past these, members notice: their pings, the messages the node passes on and its answers to WebRTC's checks wait.
const lateP99Ms = 250;
const lateMaxMs = 1_000;

type Log = (line: string) => void;

// Logs `[health]` when the event loop ran late in the last `checkEveryMs`.
export function watchEventLoop(log: Log = console.warn): () => void {
  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();
  const timer = setInterval(() => {
    const p99 = delay.percentile(99) / 1e6;
    const max = delay.max / 1e6;
    if (p99 > lateP99Ms || max > lateMaxMs)
      log(`[health] event loop late: p99 ${p99.toFixed(0)} ms, max ${max.toFixed(0)} ms in the last ${checkEveryMs / 1000} s`);
    delay.reset();
  }, checkEveryMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    delay.disable();
  };
}

// Logs `[net]` when a peer's connection turns "disconnected" or "failed". The node fails one whose peer didn't answer
// its ICE consent checks for 30 s (vite.werift.ts), and Trystero closes it at once.
export function watchConnection(connection: RTCPeerConnection | undefined, name: () => string, log: Log = console.warn): () => void {
  if (!connection) return () => {};
  const changed = () => {
    const state = connection.iceConnectionState;
    if (state === "disconnected" || state === "failed") log(`[net] ${name()}: connection ${state}`);
  };
  connection.addEventListener("iceconnectionstatechange", changed);
  return () => connection.removeEventListener("iceconnectionstatechange", changed);
}
