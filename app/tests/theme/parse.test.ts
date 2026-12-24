import { describe, expect, it } from "vitest";
import { parseTheme, ThemeError } from "../../src/theme/parse";
import { builtInThemes } from "../../src/theme/store";
import { themeVariables } from "../../src/theme/apply";

const base = builtInThemes[0];

function problems(file: object): string[] {
  try {
    parseTheme({ id: "t", name: "T", ...file }, base);
    return [];
  } catch (e) {
    return (e as ThemeError).problems;
  }
}

describe("parseTheme", () => {
  it("keeps a saved theme from before heading fonts", () => {
    const { heading: _heading, ...fonts } = builtInThemes[0].fonts;
    const saved = { ...builtInThemes[0], fonts };
    expect(parseTheme(saved, undefined).fonts.heading).toBeUndefined();
    expect(() => parseTheme({ ...saved, fonts: { ...fonts, heading: "url(x)" } }, undefined)).toThrow(ThemeError);
  });

  it("resolves the built-in themes", () => {
    expect(builtInThemes.map((t) => t.id)).toEqual(["makework-dark", "makework-light", "makework-oled", "makework-nier", "makework-cyber", "makework-frostfall", "makework-contra", "makework-glass", "makework-dark-glass", "makework-recon"]);
    expect(builtInThemes[2].layout).toEqual({ ...base.layout, gap: 6, margin: 16 });
    expect(builtInThemes[4].shape.corners).toBe("cut");
  });

  it("merges a partial theme over its base", () => {
    const theme = parseTheme({ id: "t", name: "T", colors: { accent: "#123456" } }, base);
    expect(theme.colors.accent).toBe("#123456");
    expect(theme.colors.dark).toBe(base.colors.dark);
  });

  it("rejects unsafe or out of range values", () => {
    expect(problems({ colors: { accent: "red; background: url(x)" } })).toHaveLength(1);
    expect(problems({ shadow: { panel: "0 0 url(https://x)" } })).toHaveLength(1);
    expect(problems({ fonts: { ui: "x} body{display:none" } })).toHaveLength(1);
    expect(problems({ layout: { gap: 999 } })).toHaveLength(1);
    expect(problems({ layout: { margin: 60 } })).toHaveLength(1);
    expect(problems({ icons: { overrides: { mic: "https://x/mic.svg" } } })).toHaveLength(1);
    expect(problems({ sounds: { message: 'data:audio/wav,")' } })).toHaveLength(1);
    expect(problems({ id: "Bad Id" })).toHaveLength(1);
    expect(problems({ glass: { opacity: 0.5, blur: 900 } })).toHaveLength(1);
    expect(problems({ glass: { opacity: "1; x", blur: 4 } })).toHaveLength(1);
    expect(problems({ border: { brackets: "yes" } })).toHaveLength(1);
    expect(problems({ glass: { opacity: 0.5, blur: 4, glow: "on" } })).toHaveLength(1);
    expect(problems({ glass: null })).toHaveLength(2);
  });

  it("writes no shadow as one that can stand beside others", () => {
    const shadows = (panel: string) => themeVariables(parseTheme({ id: "t", name: "T", shadow: { panel } }, base))["--mw-shadow-panel"];
    expect(shadows("none")).toBe("0 0 transparent");
    expect(shadows("0 1px 2px #000000")).toBe("0 1px 2px #000000");
  });

  it("gives issue severities a heat scale for the theme's scheme, unless the theme sets its own", () => {
    const dark = themeVariables(base);
    const light = themeVariables(parseTheme({ id: "t", name: "T", scheme: "light" }, base));
    for (const vars of [dark, light])
      expect(["low", "medium", "high", "severe"].every((s) => /^#[0-9a-f]{6}$/.test(vars[`--mw-severity-${s}`]))).toBe(true);
    expect(light["--mw-severity-low"]).not.toBe(dark["--mw-severity-low"]);
    expect(themeVariables(parseTheme({ id: "t", name: "T", colors: { severitySevere: "#ff0000" } }, base))["--mw-severity-severe"]).toBe("#ff0000");
    expect(problems({ colors: { severityLow: "url(x)" } })).toHaveLength(1);
  });

  it("gives code VS Code's colors for the theme's scheme, unless the theme sets its own", () => {
    const dark = themeVariables(base);
    const light = themeVariables(parseTheme({ id: "t", name: "T", scheme: "light" }, base));
    expect(dark["--mw-syntax-function"]).toBe("#dcdcaa");
    expect(light["--mw-syntax-function"]).toBe("#795e26");
    expect(themeVariables(parseTheme({ id: "t", name: "T", colors: { syntaxType: "#00ff00" } }, base))["--mw-syntax-type"]).toBe("#00ff00");
    expect(problems({ colors: { syntaxComment: "green-ish" } })).toHaveLength(1);
  });

  it("gives every view the theme's margin to snap to", () => {
    expect(base.layout.margin).toBe(12);
    expect(themeVariables(parseTheme({ id: "t", name: "T", layout: { margin: 24 } }, base))["--mw-margin"]).toBe("24px");
  });
});
