import { describe, expect, it, vi } from "vitest";
import { commitName, withinLimits } from "../../../../src/plugins/builtin/objects/commitName";
import { renamedInQuery } from "../../../../src/plugins/builtin/objects/model";

const field = (value: string) => ({ value }) as HTMLInputElement;

describe("Names typed in the objects panels", () => {
  it("shows the saved name again when it is left empty or refused", async () => {
    const save = vi.fn(async (name: string) => name !== "taken");
    const [empty, refused, kept] = [field("  "), field("taken"), field(" Better ")];
    for (const input of [empty, refused, kept]) await commitName(input, () => "Saved", save);
    expect([empty.value, refused.value, kept.value]).toEqual(["Saved", "Saved", " Better "]);
    expect(save.mock.calls).toEqual([["taken"], ["Better"]]);
  });

  it("follows a renamed field in the search", () => {
    expect(renamedInQuery('power>10 "Power"=3 superpower>1 power', "Power", "Hit points")).toBe('"Hit points">10 "Hit points"=3 superpower>1 power');
    expect(renamedInQuery("a.b:x", "a.b", "$&")).toBe("$&:x");
  });

  it("keeps numbers within a field's limits", () => {
    expect([withinLimits(12, { max: 10 }), withinLimits(-1, { min: 0 }), withinLimits(5, {})]).toEqual([10, 0, 5]);
  });
});
