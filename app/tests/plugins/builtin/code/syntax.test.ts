import darkPlus from "shiki/themes/dark-plus.mjs";
import lightPlus from "shiki/themes/light-plus.mjs";
import { describe, expect, it, vi } from "vitest";
import { defaultSyntaxColors } from "../../../../src/theme/schema";
import {
  colorMapRules, semanticKinds, semanticTokensFor, syntaxTheme, tokenName, unknownColors, type SyntaxColors,
} from "../../../../src/plugins/builtin/code/syntax";
import { createSyntaxHighlighter } from "../../../../src/plugins/builtin/code/syntaxHighlighter";

const colors = (scheme: "dark" | "light"): SyntaxColors => ({ ...defaultSyntaxColors[scheme], text: "#111111", muted: "#222222", danger: "#333333" });
const foregrounds = (theme: { tokenColors?: { settings?: { foreground?: string } }[] }) =>
  new Set(theme.tokenColors?.map((rule) => rule.settings?.foreground).filter(Boolean));

describe("code colors", () => {
  it("knows the role of every color in VS Code's Dark+ and Light+", () => {
    expect(unknownColors(darkPlus)).toEqual([]);
    expect(unknownColors(lightPlus)).toEqual([]);
  });

  it("colors VS Code's themes with the theme's syntax colors", () => {
    const mine = { ...colors("dark"), syntaxFunction: "#aa0000", syntaxVariable: "#00aa00", syntaxAttribute: "#0000aa" };
    const theme = syntaxTheme(darkPlus, mine, { "editor.background": "#000000" });
    for (const color of foregrounds(theme)) expect(Object.values(mine)).toContain(color);
    const ruleFor = (scope: string) => theme.tokenColors!.find((rule) => [rule.scope].flat().includes(scope))?.settings?.foreground;
    expect(ruleFor("entity.name.function")).toBe("#aa0000");
    // Dark+ tells these two apart only by the case of one color.
    expect(ruleFor("variable")).toBe("#00aa00");
    expect(ruleFor("entity.other.attribute-name")).toBe("#0000aa");
    expect(theme.colors?.["editor.foreground"]).toBe("#111111");
    expect(syntaxTheme(lightPlus, colors("light"), {}).type).toBe("light");
  });

  it("names tokens after their color and font style, with a rule for each", () => {
    expect(tokenName(4, 0)).toBe("mw4");
    expect(tokenName(4, 3)).toBe("mw4.bold.italic");
    const rules = colorMapRules(["", "#D4D4D4", "#569cd6ff"]);
    expect(rules.find((rule) => rule.token === "mw2")).toEqual({ token: "mw2", foreground: "569cd6", fontStyle: "" });
    expect(rules.find((rule) => rule.token === "mw2.bold.italic")?.fontStyle).toBe("bold italic");
    expect(rules.some((rule) => rule.token.startsWith("mw0"))).toBe(false);
  });

  it("keeps only the semantic tokens the editor has colors for, re-encoded", () => {
    const legend = { tokenTypes: ["keyword", "class", "variable", "typeAlias"], tokenModifiers: ["declaration", "readonly"] };
    // A keyword, then a class on the same line, a readonly variable two lines down, a type alias after it.
    const data = [1, 2, 5, 0, 0, 0, 6, 3, 1, 0, 2, 4, 1, 2, 3, 0, 3, 4, 3, 0];
    const kind = (name: string) => semanticKinds.indexOf(name);
    expect([...semanticTokensFor(data, legend)]).toEqual([
      1, 8, 3, kind("class"), 0,
      2, 4, 1, kind("variable.readonly"), 0,
      0, 3, 4, kind("type"), 0,
    ]);
    expect([...semanticTokensFor([], legend)]).toEqual([]);
  });

  it("colors a language's files with VS Code's grammar once it has loaded", async () => {
    const providers = new Map<string, { getInitialState(): unknown; tokenize(line: string, state: unknown): { endState: unknown; tokens: { startIndex: number; scopes: string }[] } }>();
    const jsonDefaults = { modeConfiguration: { tokens: true }, setModeConfiguration: vi.fn() };
    const monaco = {
      languages: { registerTokensProviderFactory: vi.fn(), setTokensProvider: (language: string, provider: never) => providers.set(language, provider) },
      json: { jsonDefaults },
    };
    const highlighter = await createSyntaxHighlighter(monaco);
    expect(await highlighter.use("cobol")).toBe(false);
    const mine = { ...colors("dark"), syntaxType: "#123456", syntaxFunction: "#654321" };
    const rules = highlighter.theme(false, mine, {});
    expect(await highlighter.use("typescript")).toBe(true);
    const tokens = providers.get("typescript")!;
    const line = "class Shape { area(): number { return 1; } }";
    const { tokens: found, endState } = tokens.tokenize(line, tokens.getInitialState());
    const colorAt = (text: string) => {
      const at = line.indexOf(text);
      const token = found.filter((t) => t.startIndex <= at).at(-1)!;
      return rules.find((rule) => rule.token === token.scopes)?.foreground;
    };
    expect(colorAt("Shape")).toBe("123456");
    expect(colorAt("area")).toBe("654321");
    expect((endState as { equals(other: unknown): boolean }).equals(tokens.tokenize(line, tokens.getInitialState()).endState)).toBe(true);

    await highlighter.use("json");
    expect(jsonDefaults.setModeConfiguration).toHaveBeenCalledWith(expect.objectContaining({ tokens: false }));
  });
});
