import type { EffectInputs, EffectValues, ImageEffect } from "../../types";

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
      for (const [index, step] of steps.entries()) {
        const { effect, amount, values } = step;
        const resolved = inputs?.(step);
        if (effect.previewSteps) {
          for (const value of effect.previewSteps(image, amount, values, resolved)) {
            yield (index + (value ?? 0)) / steps.length;
          }
        } else effect.apply(image, amount, values, resolved);
        if (index + 1 < steps.length) yield (index + 1) / steps.length;
      }
    },
  };
}
