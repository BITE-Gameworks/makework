import { filter } from "./kuwahara";
import type { EffectValues } from "../../../types";

interface Job {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  amount: number;
  values?: EffectValues;
}

self.onmessage = ({ data: job }: MessageEvent<Job>) => {
  const image = { width: job.width, height: job.height, data: job.data } as ImageData;
  for (const progress of filter(image, job.amount, job.values)) self.postMessage({ progress });
  self.postMessage({ pixels: image.data }, { transfer: [image.data.buffer] });
};
