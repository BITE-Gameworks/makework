// The built-in image effects, on the graphics card or several CPU cores where they can be.
import { effects } from "./effects";
import { onGpu } from "./gpu";
import { accelerated } from "./gpuEffects";
import { kuwaharaWork } from "./gpuKuwahara";
import { anisotropicKuwahara } from "./kuwahara";
import { parallelKuwahara } from "./parallelKuwahara";

export const acceleratedEffects = effects.map((effect) => effect === anisotropicKuwahara
  ? onGpu({ ...effect, previewSteps: parallelKuwahara }, (_image, amount, values) => kuwaharaWork(amount, values))
  : accelerated(effect));
