import { gpuKuwahara } from "./gpuKuwahara";
import KuwaharaWorker from "./kuwaharaWorker?worker&inline";
import { filter, filterRadius } from "./kuwahara";
import type { EffectValues } from "../../types";

export function* parallelKuwahara(image: ImageData, amount: number, values?: EffectValues) {
  if (yield* gpuKuwahara(image, amount, values)) return;
  const { width, height, data } = image;
  const count = Math.min(6, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1, Math.floor(height / 64));
  if (count < 2 || width * height < 100000 || typeof Worker === "undefined") {
    yield* filter(image, amount, values);
    return;
  }

  const workers: Worker[] = [];
  const shares = new Float32Array(count);
  const output = new Uint8ClampedArray(data.length);
  // A sample reaches two radii. Its smoothed structure tensor needs three more rows.
  const overlap = 2 * filterRadius(amount, values) + 3;
  const stride = 4 * width;
  let failed = false, completed = 0;
  try {
    for (let i = 0; i < count; i++) {
      const start = Math.floor(height * i / count), end = Math.floor(height * (i + 1) / count);
      const top = Math.max(0, start - overlap), bottom = Math.min(height, end + overlap);
      const worker = new KuwaharaWorker();
      workers.push(worker);
      worker.onerror = (e) => {
        e.preventDefault();
        failed = true;
      };
      worker.onmessageerror = () => { failed = true; };
      worker.onmessage = ({ data: result }) => {
        if (result.pixels) {
          output.set(result.pixels.subarray((start - top) * stride, (end - top) * stride), start * stride);
          shares[i] = 1;
          completed++;
        } else shares[i] = result.progress;
      };
      const input = data.slice(top * stride, bottom * stride);
      worker.postMessage({ data: input, width, height: bottom - top, amount, values }, [input.buffer]);
    }
    while (!failed && completed < count) yield shares.reduce((sum, share) => sum + share, 0) / count;
    if (!failed) data.set(output);
  } catch {
    failed = true;
  } finally {
    for (const worker of workers) worker.terminate();
  }
  if (failed) yield* filter(image, amount, values);
}
