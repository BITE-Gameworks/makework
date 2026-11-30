// werift as nodes run it (vite.werift.ts): the tests load it through the same change as the node build.
import { describe, expect, it } from "vitest";
import { consentResponseTimeoutMs } from "werift";

describe("werift's ICE consent", () => {
  it("waits up to 4 s for each answer, however short the first round trip was", () => {
    expect(consentResponseTimeoutMs(0.02)).toBe(4_000);
    expect(consentResponseTimeoutMs(undefined)).toBe(4_000);
    // A long round trip still waits longer, as werift would.
    expect(consentResponseTimeoutMs(3)).toBe(6_200);
  });
});
