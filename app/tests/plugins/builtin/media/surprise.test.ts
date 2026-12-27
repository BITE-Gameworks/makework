import { describe, expect, it } from "vitest";
import { kindOf } from "../../../../src/plugins/builtin/media/audioEffects";
import { effects } from "../../../../src/plugins/builtin/media/image/effects";
import { settingKind } from "../../../../src/plugins/builtin/media/image/effectStack";
import { pictureMixes, soundMixes, surprise, type Mix, type Surprise } from "../../../../src/plugins/builtin/media/surprise";
import type { EffectKind } from "../../../../src/plugins/builtin/media/effectSettings";

const pictureKind = (type: string) => { const e = effects.find((x) => x.label === type); return e && settingKind(e); };

describe("surprise mixes", () => {
  it.each<[string, Mix[], (type: string) => EffectKind | undefined]>([["sound", soundMixes, kindOf], ["picture", pictureMixes, pictureKind]])("name effects and settings that exist: %s", (_what, mixes, find) => {
    for (const mix of mixes) for (const [type, values] of mix.effects) {
      const parameters = find(type)?.parameters ?? [];
      for (const [key, value] of Object.entries(values)) {
        const p = parameters.find((x) => x.key === key);
        expect(p, `${mix.name}: ${type} ${key}`).toBeDefined();
        if (p?.type === "choice") expect(p.options).toContain(value);
        if (p?.type === "number") expect(value).toSatisfy((v: number) => v >= p.min && v <= p.max);
      }
    }
  });

  it("never gives the same mix twice in a row and keeps settings in range", () => {
    let last: string | null = null;
    for (let i = 0; i < 60; i++) {
      const got: Surprise = surprise(soundMixes, kindOf, last)!;
      expect(got.name).not.toBe(last);
      last = got.name;
      for (const e of got.effects) for (const p of kindOf(e.type)!.parameters) expect(e.values[p.key]).toSatisfy((v: number) => v >= p.min && v <= p.max);
    }
    expect(surprise(soundMixes, () => undefined, null)).toBeNull();
  });
});
