import { describe, expect, it } from "vitest";
import { creditLine, creditsText, groupCredits, isNonCommercial, licenseInfo, mergeCredits, ownWork, parseCredits } from "../../src/core/credits";

const rain = { title: "Rain", author: "Ann", license: "http://creativecommons.org/licenses/by-nc/4.0/", source: "https://example.org/rain" };
const wind = { title: "Wind", author: "Bo", license: "CC BY-NC 4.0 (not for commercial use)" };

describe("credits", () => {
  it("knows a license by its name or its link", () => {
    expect(licenseInfo(rain.license)).toEqual(licenseInfo(wind.license));
    expect(licenseInfo("CC0 (public domain)")).toEqual(licenseInfo("https://creativecommons.org/publicdomain/zero/1.0/"));
    expect(licenseInfo("MIT")).toEqual({ name: "MIT" });
    expect([rain.license, "CC BY-SA-NC 4.0", "Attribution NonCommercial", "CC BY 4.0"].map(isNonCommercial)).toEqual([true, true, true, false]);
  });

  it("keeps terms added to a license", () => {
    const url = "https://creativecommons.org/licenses/by/4.0/";
    expect(licenseInfo("CC BY 4.0 (no AI training)")).toEqual({ name: "CC BY 4.0 (no AI training)", url });
    expect(licenseInfo(`${url} no AI training`)).toEqual({ name: "CC BY 4.0 no AI training", url });
    expect(licenseInfo("CC BY 4.0 International").name).toBe("CC BY 4.0");
    expect(licenseInfo("CC0 1.0 Universal").name).toBe("CC0 1.0");
  });

  it("puts what needs a look on top and groups the rest by license", () => {
    const { check, groups } = groupCredits([
      rain, wind, { title: "Voice", author: "Cy" }, { title: "Import 1" }, { title: "Song", made: "Made with ACE-Step" }, { title: "Drum", license: ownWork },
    ]);
    expect(check.map((g) => [g.title, g.credits.map((c) => c.title)])).toEqual([
      ["Not for commercial use", ["Rain", "Wind"]], ["License not stated", ["Voice"]], ["No credit given", ["Import 1"]],
    ]);
    expect(groups.map((g) => [g.title, g.credits.map((c) => c.title)])).toEqual([["CC BY-NC 4.0", ["Rain", "Wind"]], ["Made with AI", ["Song"]], [ownWork, ["Drum"]]]);
  });

  it("writes a credits file, with links that stay links", () => {
    expect(creditLine(rain)).toBe('"Rain" by Ann, CC BY-NC 4.0, https://example.org/rain');
    const text = creditsText("Credits for *art*", [{ ...rain, title: "my_rain", license: "CC BY 4.0" }], true);
    expect(text).toBe('# Credits for \\*art\\*\n\n## CC BY 4.0\n\n<https://creativecommons.org/licenses/by/4.0/>\n\n- "my\\_rain" by Ann, <https://example.org/rain>\n');
  });

  it("escapes a source that would end its link", () => {
    expect(creditsText("Credits", [{ title: "A", author: "Ann", license: "MIT", source: "https://a.org/x>y" }], true)).toContain("https://a.org/x\\>y");
  });

  it("reads stored credits and drops what isn't one", () => {
    expect(parseCredits("oops")).toEqual([]);
    expect(parseCredits(JSON.stringify([{ author: " Ann ", junk: 1 }, {}, null, { link: { channelId: 2, itemId: 3 } }]))).toEqual([{ author: "Ann" }, { link: { channelId: 2, itemId: 3 } }]);
    expect(mergeCredits([rain], [{ ...rain }, wind])).toEqual([rain, wind]);
  });
});
