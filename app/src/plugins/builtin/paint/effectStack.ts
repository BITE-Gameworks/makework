import type { EffectValues, ImageEffect } from "../../types";

export interface EffectStep {
  effect: ImageEffect;
  values: EffectValues;
  amount: number;
  visible: boolean;
}

export function stackedEffect(stack: EffectStep[]): ImageEffect | undefined {
  const steps = stack.filter((step) => step.visible);
  if (!steps.length) return;
  return {
    label: steps.length === 1 ? steps[0]!.effect.label : "Apply effect stack",
    apply(image) {
      for (const { effect, amount, values } of steps) effect.apply(image, amount, values);
    },
    *previewSteps(image) {
      for (const [index, { effect, amount, values }] of steps.entries()) {
        if (effect.previewSteps) {
          for (const value of effect.previewSteps(image, amount, values)) {
            yield (index + (value ?? 0)) / steps.length;
          }
        } else effect.apply(image, amount, values);
        if (index + 1 < steps.length) yield (index + 1) / steps.length;
      }
    },
  };
}
