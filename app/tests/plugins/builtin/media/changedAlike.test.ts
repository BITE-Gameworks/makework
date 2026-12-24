import { expect, it } from "vitest";
import { applySampleEffects, effectSteps, newEffect } from "../../../../src/plugins/builtin/media/audioEffects";
import { changedAlike } from "../../../../src/plugins/builtin/media/effectSettings";

const effect = (type: string, values: Record<string, number> = {}, on = true) => ({ type, on, values });

it("changes another region's effects the same way and keeps its others", () => {
  const before = [effect("glow", { size: 1, gain: 2 }), effect("blur")];
  const own = [effect("noise", { amount: 5 }), effect("glow", { size: 9, gain: 9 })];
  const sized = [{ ...before[0]!, values: { size: 3, gain: 2 } }, before[1]!];
  expect(changedAlike(own, before, sized)).toEqual([own[0], effect("glow", { size: 3, gain: 9 })]);
  expect(changedAlike(own, before, [{ ...before[0]!, on: false }, before[1]!])[1]).toEqual(effect("glow", { size: 9, gain: 9 }, false));
  expect(changedAlike(own, before, [before[1]!])).toEqual([own[0]]);
  expect(changedAlike(own, before, [...before, effect("sepia")])).toEqual([...own, effect("sepia")]);
  expect(changedAlike(own, before, [before[1]!, before[0]!])).toBe(own);
  expect(changedAlike(before, before, sized)).toBe(sized);
});

it("reorders regions that have the same effects", () => {
  const before = [effect("glow"), effect("blur")];
  const own = [effect("glow", { size: 4 }), effect("blur", { size: 5 })];
  expect(changedAlike(own, before, [before[1]!, before[0]!])).toEqual([own[1], own[0]]);
});

it("amplifies before normalizing when it comes first", () => {
  const loud = { ...newEffect("gain"), values: { db: 20 } };
  const even = { ...newEffect("normalize"), values: { db: 0 } };
  const { samples, live } = effectSteps([loud, even, loud, newEffect("echo")]);
  expect([samples, live]).toEqual([[loud, even], [loud, newEffect("echo")]]);
  expect(applySampleEffects([new Float32Array([0.25, 0.5])], samples, 8)[0]).toEqual(new Float32Array([0.5, 1]));
});
