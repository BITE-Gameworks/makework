import { describe, expect, it } from "vitest";
import type { Gpu } from "../../src/ainode/hardware";
import { imageCards, imageUse, placeImage, widenedNeed } from "../../src/ainode/imagePlacement";

const gib = 1024 ** 3;
const gpu = (name: string, free: number): Gpu => ({ vendor: "nvidia", name, memory: 24 * gib, free: free * gib });
const card = (name: string, free: number, off = false) => ({ name, free: free * gib, gpu: { ...gpu(name, free), id: name, off } });
const cards = [card("Vulkan0", 24), card("Vulkan1", 8)];
const need = (text: number, picture: number) => ({ text: text * gib, picture: picture * gib, work: 2 * gib });

describe("image models on several cards", () => {
  it("reads the cards by name, whatever order the driver lists them in", () => {
    const listed = "Vulkan0\tNVIDIA GeForce RTX 3090\nVulkan1\tNVIDIA GeForce RTX 3070 Ti\nCPU\tSome processor\n";
    expect(imageCards(listed, [gpu("NVIDIA GeForce RTX 3070 Ti", 7), gpu("NVIDIA GeForce RTX 3090", 23)]).map(({ name, free }) => ({ name, free })))
      .toEqual([{ name: "Vulkan0", free: 23 * gib }, { name: "Vulkan1", free: 7 * gib }]);
  });

  it("leaves one card, and a model that fits on it, alone", () => {
    expect(placeImage(cards.slice(0, 1), need(9, 20))).toBeNull();
    expect(placeImage(cards, need(5, 10))).toBeNull();
  });

  it("puts the text encoders on the second card when all doesn't fit on the first", () => {
    expect(placeImage(cards, need(9, 14))).toBe("diffusion=Vulkan0,vae=Vulkan0,te=Vulkan1");
    expect(placeImage(cards, need(20, 14))).toBeNull();
  });

  it("splits a model too large for the first card, unless it is too large for all", () => {
    expect(placeImage(cards, need(5, 25))).toBe("diffusion=Vulkan0&Vulkan1,vae=Vulkan0,te=Vulkan0");
    expect(placeImage(cards, need(5, 40))).toBeNull();
  });

  it("names the card to use when others are turned off", () => {
    expect(placeImage([card("Vulkan0", 24, true), card("Vulkan1", 8)], need(9, 14))).toBe("Vulkan1");
    expect(placeImage([card("Vulkan0", 24), card("Vulkan1", 8, true)], null)).toBe("Vulkan0");
    expect(placeImage(cards, null)).toBeNull();
    expect(placeImage([card("Vulkan0", 24, true)], need(1, 1))).toBe("cpu");
  });

  it("shares a job over two cards when asked, and only where the text encoder fits whole", () => {
    expect(placeImage(cards, need(5, 10), { mode: "parts" })).toBe("diffusion=Vulkan0,vae=Vulkan0,te=Vulkan1");
    expect(placeImage(cards, need(7.5, 10), { mode: "parts" })).toBe("Vulkan0");
    expect(placeImage(cards, need(0, 4), { mode: "parts" })).toBe("Vulkan0");
    expect(placeImage(cards, need(5, 4), { mode: "parts", first: "Vulkan1" })).toBe("diffusion=Vulkan1,vae=Vulkan1,te=Vulkan0");
  });

  it("takes the chosen card first while a model fits on it", () => {
    expect(placeImage(cards, need(1, 4), { first: "Vulkan1" })).toBe("Vulkan1");
    expect(placeImage(cards, null, { first: "Vulkan1" })).toBe("Vulkan1");
    expect(placeImage(cards, need(5, 10), { first: "Vulkan1" })).toBe("Vulkan0");
    expect(placeImage(cards, need(9, 14), { first: "Vulkan1" })).toBe("diffusion=Vulkan0,vae=Vulkan0,te=Vulkan1");
    expect(imageUse(cards, "Vulkan1", need(1, 4)).estimate).toEqual({ Vulkan1: 5 * gib });
  });

  it("runs an FP8 model as a 16-bit one only when that fits on one card", () => {
    expect(widenedNeed(cards, need(0, 4))).toBeNull();
    expect(widenedNeed(cards, { ...need(0, 4), fp8: 4 * gib })).toEqual(need(0, 8));
    expect(widenedNeed(cards, { ...need(5, 20), fp8: 20 * gib })).toBeNull();
    expect(widenedNeed([card("Vulkan0", 24, true), card("Vulkan1", 8)], { ...need(0, 4), fp8: 4 * gib })).toBeNull();
  });

  it("reckons what a placed model takes on each card", () => {
    expect(imageUse(cards, "diffusion=Vulkan0,vae=Vulkan0,te=Vulkan1", need(6, 14)))
      .toEqual({ estimate: { Vulkan0: 14 * gib, Vulkan1: 6 * gib }, note: { Vulkan1: "text encoder" } });
    expect(imageUse(cards, null, need(4, 6)).estimate).toEqual({ Vulkan0: 10 * gib });
  });
});
