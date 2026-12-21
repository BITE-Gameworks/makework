import { describe, expect, it } from "vitest";
import { semanticLegendOf } from "../../../../src/plugins/builtin/code/lsp";

describe("language server capabilities", () => {
  it("reads the semantic token legend of servers that send a whole file's tokens", () => {
    const legend = { tokenTypes: ["class", "function"], tokenModifiers: ["readonly"] };
    expect(semanticLegendOf({ semanticTokensProvider: { legend, full: true } })).toEqual(legend);
    expect(semanticLegendOf({ semanticTokensProvider: { legend: { tokenTypes: ["class"] }, full: { delta: true } } }))
      .toEqual({ tokenTypes: ["class"], tokenModifiers: [] });
    expect(semanticLegendOf({ semanticTokensProvider: { legend, range: true } })).toBeNull();
    expect(semanticLegendOf({})).toBeNull();
    expect(semanticLegendOf(undefined)).toBeNull();
  });
});
