import { expect, it } from "vitest";
import { stackedEffect, type EffectStep } from "../../../../src/plugins/builtin/media/image/effectStack";

const add: EffectStep = {
  amount: 1, visible: true, values: { increment: 3 },
  effect: {
    label: "Add",
    apply(image, amount, values) {
      image.data[0] = image.data[0]! + amount * Number(values!.increment);
    },
  },
};

const double: EffectStep = {
  ...add,
  effect: {
    label: "Double",
    apply(image) { image.data[0] = image.data[0]! * 2; },
    *previewSteps(image) {
      yield 0.5;
      image.data[0] = image.data[0]! * 2;
    },
  },
};

it("runs enabled effects in order with independent values and combined progress", () => {
  const image = { data: new Uint8ClampedArray(4) } as ImageData;
  const stack = stackedEffect([add, { ...add, visible: false }, double, { ...add, values: { increment: 5 } }])!;
  expect([...stack.previewSteps!(image, 1)]).toEqual([1 / 3, 0.5, 2 / 3]);
  expect(image.data[0]).toBe(11);
  image.data.fill(0);
  stack.apply(image, 1);
  expect(image.data[0]).toBe(11);
  image.data.fill(0);
  stackedEffect([double, add])!.apply(image, 1);
  expect(image.data[0]).toBe(3);
});

it("disables Apply for empty and fully hidden stacks", () => {
  expect(stackedEffect([])).toBeUndefined();
  expect(stackedEffect([{ ...add, visible: false }])).toBeUndefined();
});

it("releases the current preview when a stack is cancelled", () => {
  let closed = false;
  const effect = { ...add.effect, *previewSteps() {
    try { yield 0.1; } finally { closed = true; }
  } };
  const preview = stackedEffect([{ ...add, effect }, add])!.previewSteps!({} as ImageData, 1);
  preview.next();
  preview.return(undefined);
  expect(closed).toBe(true);
});
