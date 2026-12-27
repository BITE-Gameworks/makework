import { expect, it } from "vitest";
import { beatParts, grooves } from "../../../../src/plugins/builtin/sound/starter";

it.each(grooves.map((g) => [g.name, g] as const))("makes a beat that fills its bars without clipping: %s", (_name, groove) => {
  const end = (60 / groove.bpm) * 16;
  for (const { name, samples, starts } of beatParts(groove)) {
    const peak = samples.reduce((most, x) => Math.max(most, Math.abs(x)), 0);
    expect(peak, name).toBeGreaterThan(0.1);
    expect(peak, name).toBeLessThanOrEqual(1);
    expect(starts.length, name).toBeGreaterThan(0);
    expect(Math.max(...starts), name).toBeLessThan(end);
  }
});
