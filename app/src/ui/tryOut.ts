// Shows what a choice would do while the pointer rests on it, and takes it back when it leaves.
import { onCleanup } from "solid-js";

// Passing over a list on the way elsewhere shows nothing.
const restMs = 120;

export function createTryOut<T>(show: (value: T | null) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let shown = false;
  const stop = () => {
    clearTimeout(timer);
    if (!shown) return;
    shown = false;
    show(null);
  };
  onCleanup(stop);
  return {
    // What was tried before is always taken back first, so `show` starts from the work as it is.
    over(value: T) {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stop();
        shown = true;
        show(value);
      }, restMs);
    },
    stop,
  };
}
