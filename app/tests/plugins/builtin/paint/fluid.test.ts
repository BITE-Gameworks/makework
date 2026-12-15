import { expect, it } from "vitest";
import { PaintFluid, fluidDefaults } from "../../../../src/plugins/builtin/paint/fluid";

function measure(fluid: PaintFluid) {
  let mass = 0, moment = 0;
  for (let y = 0; y < fluid.height; y++) for (let x = 0; x < fluid.width; x++) {
    const pigment = fluid.pigment(x, y);
    mass += pigment;
    moment += pigment * y;
  }
  return { mass, center: moment / mass };
}

it("conserves pigment on a closed canvas while drying", () => {
  const fluid = new PaintFluid(19, 17, true, true, true);
  fluid.deposit(0, 0, 1, 255, 0, 0);
  fluid.deposit(18, 16, 0.5, 0, 0, 255);
  const initial = measure(fluid);
  let ticks = 0;
  while (fluid.step() && ticks < 300) ticks++;
  expect(ticks).toBeGreaterThan(1);
  expect(ticks).toBeLessThan(300);
  expect(measure(fluid).mass).toBeCloseTo(initial.mass, 5);
  expect(fluid.step()).toBe(false);
});

it("transports more pigment downhill in a deep pool than in a thin wash", () => {
  const run = (amount: number, gravity: boolean) => {
    const fluid = new PaintFluid(24, 80, false, gravity, false);
    for (let x = 6; x < 18; x++) for (let y = 5; y < 17; y++) fluid.deposit(x, y, amount, 90, 50, 20);
    for (let t = 0; t < 35; t++) fluid.step();
    return measure(fluid).center;
  };
  expect(run(1, true)).toBeGreaterThan(run(0.12, true) + 2);
  expect(run(1, true)).toBeGreaterThan(run(1, false) + 2);
});

it("mixes wet pigment across a boundary and lifts bound pigment when rewetted", () => {
  const fluid = new PaintFluid(15, 15, true, false, false);
  fluid.deposit(6, 7, 1, 255, 0, 0);
  fluid.deposit(8, 7, 1, 0, 0, 255);
  for (let i = 0; i < 4; i++) fluid.step();
  const data = new Uint8ClampedArray(4);
  fluid.render(data, { x: 7, y: 7, w: 1, h: 1 });
  expect(data[0]).toBeGreaterThan(0);
  expect(data[2]).toBeGreaterThan(0);
  for (let i = 0; i < 120; i++) fluid.step();
  const before = fluid.pigment(7, 7);
  fluid.deposit(7, 7, 1, 0, 255, 0);
  for (let i = 0; i < 10; i++) fluid.step();
  expect(fluid.pigment(7, 7)).toBeLessThan(before + 0.95);
});

it("picks up a tint beyond the brush footprint and carries it into clear cells", () => {
  const run = (pickup: number, alpha: number) => {
    const fluid = new PaintFluid(11, 1, true, false, false, { ...fluidDefaults, pickup });
    const base = new Uint8ClampedArray(44);
    base.set([255, 0, 0, alpha], 5 * 4);
    fluid.setUnderlying(base);
    fluid.deposit(4, 0, 1, 0, 0, 255);
    for (let i = 0; i < 12; i++) fluid.step();
    const data = new Uint8ClampedArray(4);
    fluid.render(data, { x: 6, y: 0, w: 1, h: 1 });
    return data;
  };
  const tinted = run(fluidDefaults.pickup, 255);
  expect(tinted[0]).toBeGreaterThan(0);
  expect(tinted[0]).toBeLessThan(tinted[2]);
  expect(run(1, 255)[0]).toBeGreaterThan(tinted[0]);
  expect(run(0, 255)[0]).toBe(0);
  expect(run(1, 0)[0]).toBe(0);
  expect(tinted[3]).toBe(run(0, 255)[3]);
});

it("responds to water load and gravity settings", () => {
  const run = (water: number, gravityStrength: number) => {
    const fluid = new PaintFluid(9, 50, true, true, false, { ...fluidDefaults, water, gravityStrength });
    for (let y = 8; y < 13; y++) fluid.deposit(4, y, 1, 20, 100, 180);
    let ticks = 0;
    while (fluid.step() && ticks < 300) ticks++;
    return { ticks, ...measure(fluid) };
  };
  expect(run(1.5, 0).ticks).toBeGreaterThan(run(0.25, 0).ticks);
  expect(run(1, 2).center).toBeGreaterThan(run(1, 0).center);
});

it.each([-180, -90, -45, 0, 45, 90, 180])("keeps gravity screen-down at %i degrees", (angle) => {
  const fluid = new PaintFluid(65, 65, false, true, false);
  for (let y = 28; y <= 36; y++) for (let x = 28; x <= 36; x++) fluid.deposit(x, y, 1, 0, 0, 255);
  for (let tick = 0; tick < 20; tick++) fluid.step(angle);
  let dx = 0, dy = 0;
  for (let y = 0; y < 65; y++) for (let x = 0; x < 65; x++) {
    dx += (x - 32) * fluid.pigment(x, y);
    dy += (y - 32) * fluid.pigment(x, y);
  }
  const radians = angle * Math.PI / 180;
  const down = dx * Math.sin(radians) + dy * Math.cos(radians);
  const sideways = dx * Math.cos(radians) - dy * Math.sin(radians);
  expect(down).toBeGreaterThan(Math.abs(sideways) * 3);
  expect(measure(fluid).mass).toBeCloseTo(81 * 1.8, 3);
});

it.each([true, false])("feeds a longer drip while held with watercolor %s", (wet) => {
  const reach = (passes: number) => {
    const fluid = new PaintFluid(40, 90, wet, true, true);
    for (let t = 0; t < 200; t++) {
      if (t % 2 === 0 && t < passes * 2) {
        for (let x = 16; x <= 23; x++) for (let y = 6; y <= 13; y++) {
          fluid.deposit(x, y, t ? 0.15 : 1, 20, 10, 0);
        }
      }
      fluid.step();
    }
    let bottom = 0;
    for (let y = 0; y < 90; y++) for (let x = 0; x < 40; x++) {
      if (fluid.pigment(x, y) > 0.1) bottom = y;
    }
    return bottom;
  };
  expect(reach(30)).toBeGreaterThan(reach(1) + 5);
});

it("redirects a running wash after the canvas turns", () => {
  const fluid = new PaintFluid(65, 65, false, true, false);
  for (let y = 25; y < 39; y++) for (let x = 25; x < 39; x++) fluid.deposit(x, y, 1, 255, 0, 0);
  const centerX = () => {
    let total = 0;
    for (let y = 0; y < 65; y++) for (let x = 0; x < 65; x++) total += fluid.pigment(x, y) * x;
    return total / measure(fluid).mass;
  };
  for (let tick = 0; tick < 6; tick++) fluid.step(0);
  const before = centerX();
  for (let tick = 0; tick < 14; tick++) fluid.step(-90);
  expect(centerX()).toBeLessThan(before - 1);
});

it("leaves weave exposed in thin paint and fills it under accumulated pigment", () => {
  const fluid = new PaintFluid(1, 1, false, true, true);
  const above = new Uint8ClampedArray(4);
  fluid.deposit(0, 0, 0.1, 255, 0, 0);
  fluid.render(above, fluid.bounds!, true);
  expect(above[3]).toBe(0);
  fluid.deposit(0, 0, 1, 255, 0, 0);
  fluid.render(above, fluid.bounds!, true);
  expect(above[3]).toBeGreaterThan(200);
  expect(above[0]).toBe(255);
});

it("changes the distribution of wet pigment without losing mass", () => {
  function wash(options: Partial<typeof fluidDefaults>) {
    const fluid = new PaintFluid(15, 15, true, false, true, { ...fluidDefaults, ...options });
    fluid.deposit(7, 7, 2, 180, 80, 30);
    for (let i = 0; i < 8; i++) fluid.step(0);
    fluid.deposit(8, 7, 1, 0, 120, 80);
    for (let i = 0; i < 30; i++) fluid.step(0);
    return Array.from({ length: 225 }, (_, i) => fluid.pigment(i % 15, Math.floor(i / 15)));
  }
  const plain = wash({});
  for (const option of [{ granulation: 1 }, { bloom: 1 }, { edgeDarkening: 1 }]) {
    const changed = wash(option);
    expect(changed).not.toEqual(plain);
    expect(changed.reduce((a, b) => a + b)).toBeCloseTo(plain.reduce((a, b) => a + b), 4);
  }
});
