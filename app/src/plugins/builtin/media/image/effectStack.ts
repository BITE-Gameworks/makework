// Several effects as one, run from top to bottom.
import type { EffectInputs, EffectValues, ImageEffect } from "../../../types";
import { drawChain, needsPixels, runsOnGpu, type GpuEffect, type GpuWork } from "./gpu";

export interface EffectStep {
  effect: ImageEffect;
  values: EffectValues;
  amount: number;
  visible: boolean;
}

export function stackedEffect(stack: EffectStep[], inputs?: (step: EffectStep) => EffectInputs): ImageEffect | undefined {
  const steps = stack.filter((step) => step.visible);
  if (!steps.length) return;
  return {
    label: steps.length === 1 ? steps[0]!.effect.label : "Apply effect stack",
    apply(image) {
      for (const step of steps) step.effect.apply(image, step.amount, step.values, inputs?.(step));
    },
    *previewSteps(image) {
      const resolved = steps.map((step) => inputs?.(step));
      for (let at = 0; at < steps.length;) {
        const chain = gpuChain(image, steps, resolved, at);
        const started = at;
        const progress = (part: number) => (started + part) / steps.length;
        if (chain.length && (yield* scaled(drawChain(image, chain), (v) => progress(v * chain.length)))) at += chain.length;
        else {
          const { effect, amount, values } = steps[at]!;
          if (effect.previewSteps) yield* scaled(effect.previewSteps(image, amount, values, resolved[at]), (v) => progress(v ?? 0));
          else effect.apply(image, amount, values, resolved[at]);
          at++;
        }
        if (at < steps.length) yield at / steps.length;
      }
    },
  };
}

// The effects from `at` on that the graphics card can run one after another without the picture coming back between.
function gpuChain(image: ImageData, steps: EffectStep[], inputs: (EffectInputs | undefined)[], at: number) {
  const chain: GpuWork[] = [];
  for (let i = at; i < steps.length; i++) {
    const { effect, amount, values } = steps[i]!;
    const work = (effect as GpuEffect).gpuWork?.(i === at ? image : null, amount, values, inputs[i]);
    if (!work || work === needsPixels || !runsOnGpu(work)) break;
    chain.push(work);
  }
  return chain;
}

function* scaled<T, R>(work: Generator<T, R>, place: (value: T) => number): Generator<number, R> {
  try {
    let next = work.next();
    while (!next.done) {
      yield place(next.value);
      next = work.next();
    }
    return next.value;
  } finally {
    work.return(undefined as R);
  }
}
