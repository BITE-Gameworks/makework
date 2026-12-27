import { describe, expect, it, vi } from "vitest";
import type { Gpu } from "../../src/ainode/hardware";
import type { CardMode, ImageNeed } from "../../src/ainode/imagePlacement";
import { SdPool } from "../../src/ainode/sdPool";
import type { SdRun } from "../../src/ainode/sdcpp";

const gib = 1024 ** 3;
const need = (size: number): ImageNeed => ({ text: 0, picture: size * gib, work: gib });

// Two cards, and servers that start at once; `failing` names those that don't.
function setUp({ mode = "jobs" as CardMode, second = {} as Partial<Gpu>, ram = true, failing = "", first = undefined as string | undefined } = {}) {
  const gpus: Gpu[] = [
    { vendor: "nvidia", name: "RTX A", memory: 24 * gib, free: 23 * gib, id: "a" },
    { vendor: "nvidia", name: "RTX B", memory: 24 * gib, free: 22 * gib, id: "b", ...second },
  ];
  const started: { name: string; backend: string | null }[] = [];
  const pool = new SdPool({
    choice: () => ({ mode, first }), gpus: async () => gpus, hasRam: () => ram,
    start: async (name, place) => {
      if (name === failing) throw new Error("no");
      started.push({ name, backend: place("CUDA0\tNVIDIA RTX A\nCUDA1\tNVIDIA RTX B\n", gpus).backend });
      return { state: "ready", error: null, pid: started.length, stop: async () => {} } as unknown as SdRun;
    },
  });
  const finish: (() => void)[] = [];
  const running: string[][] = [];
  const ask = (model: string, size = 8, pictures = 1) => pool.use({ need: need(size), model, pictures, signal: new AbortController().signal }, (_run, { cards }) => {
    running.push(cards);
    return new Promise<void>((done) => finish.push(done));
  });
  return { pool, started, running, finish, ask };
}

describe("image servers", () => {
  it("make pictures on a second card while the first is busy, and the next one where a card is free first", async () => {
    const { ask, running, finish, started, pool } = setUp();
    const jobs = [ask("x")];
    await vi.waitFor(() => expect(running).toEqual([["a"]]));
    jobs.push(ask("y"));
    await vi.waitFor(() => expect(running).toEqual([["a"], ["b"]]));
    expect(started).toEqual([{ name: "images", backend: "CUDA0" }, { name: "images-b", backend: "CUDA1" }]);
    jobs.push(ask("x"));
    await new Promise((done) => setTimeout(done, 400));
    expect(running).toHaveLength(2);
    finish[1]!();
    await vi.waitFor(() => expect(running).toEqual([["a"], ["b"], ["b"]]));
    finish.forEach((done) => done());
    await Promise.all(jobs);
    expect(pool.busy).toBe(false);
    await pool.stop();
    expect(pool.running).toBe(false);
  });

  it("make a batch on the largest card, though the owner uses another one first", async () => {
    const { ask, running, finish } = setUp({ first: "b", second: { memory: 8 * gib, free: 8 * gib } });
    const jobs = [ask("x", 5, 4)];
    await vi.waitFor(() => expect(running).toEqual([["a"]]));
    jobs.push(ask("x", 5));
    await vi.waitFor(() => expect(running).toEqual([["a"], ["b"]]));
    finish.forEach((done) => done());
    await Promise.all(jobs);
  });

  it.each([
    ["turned off", { mode: "one" as const }],
    ["without room on the other card", { second: { free: 4 * gib } }],
    ["with the other card turned off", { second: { off: true } }],
    ["without memory for another server", { ram: false }],
    ["when the other card's server doesn't start", { failing: "images-b" }],
  ])("stay on one card %s", async (_when, options) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ask, running, finish, started } = setUp(options);
    const jobs = [ask("x")];
    await vi.waitFor(() => expect(running).toHaveLength(1));
    jobs.push(ask("x"));
    await vi.waitFor(() => expect(running).toEqual([["a"], ["a"]]));
    expect(started.map((s) => s.name)).toEqual(["images"]);
    finish.forEach((done) => done());
    await Promise.all(jobs);
  });
});
