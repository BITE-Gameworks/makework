// Lets long work on the main thread run in short slices, so input and drawing get their turn between them.
const sliceMs = 10;

// A message, not a timer: timers of a hidden page wait a second each.
const nextTask = () => new Promise<void>((resolve) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    resolve();
  };
  port2.postMessage(null);
});

// `due` says when the slice is used up; `rest` then gives way and starts the next one.
export function createSlices(ms = sliceMs): { due(): boolean; rest(): Promise<void> } {
  let started = performance.now();
  return {
    due: () => performance.now() - started >= ms,
    async rest() {
      await nextTask();
      started = performance.now();
    },
  };
}
