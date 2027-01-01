import { describe, expect, it } from "vitest";
import type { SoundResult } from "../../../../src/core/userServer";
import type { DiskContext } from "../../../../src/plugins/types";
import { soundDisk } from "../../../../src/plugins/builtin/sound/disk";
import { fits } from "../../../../src/plugins/builtin/sound/freesoundSkills";
import { createNamer } from "../../../../src/p2p/diskView";

const ref = (n: number) => `mwc:${String(n).repeat(64)}`;

describe("an audio channel's folder", () => {
  it("holds the library's sounds with their credits", async () => {
    const clips = [
      { id: 1, name: "Rain.wav", url: ref(1), mime: "audio/wav", author: "Ann", license: "CC0", source: "https://freesound.org/people/Ann/sounds/1/" },
      { id: 2, name: "Rain.wav", url: ref(2), mime: "audio/wav" },
      { id: 3, name: "Step 1.5", url: ref(3), mime: "audio/mpeg" },
      { id: 4, name: "Gone.wav", url: ref(4), mime: "audio/wav", deleted: true },
    ];
    const entries = await soundDisk.entries({ rows: () => clips, name: createNamer(), channel: { id: 9, name: "effects" } } as unknown as DiskContext);
    expect(entries.map((e) => e.path[0])).toEqual(["Rain.wav", "Rain (2).wav", "Step 1.5.mp3", "CREDITS.md"]);
    const credits = (entries.at(-1) as { text: string }).text;
    expect(credits).toContain("Ann");
    expect(credits).not.toContain("Gone");
  });
});

describe("sounds found on Freesound", () => {
  const sound = (license: string, duration = 2): SoundResult => ({
    name: "Rain", username: "ann", license, duration, url: "https://freesound.org/people/ann/sounds/12/", previews: { "preview-hq-mp3": "https://cdn.freesound.org/previews/1.mp3" },
  });
  const zero = "http://creativecommons.org/publicdomain/zero/1.0/";
  const by = "https://creativecommons.org/licenses/by/4.0/";
  const nc = "https://creativecommons.org/licenses/by-nc/4.0/";

  it("are kept by license and length", () => {
    const passing = (license: string) => [zero, by, nc].filter((l) => fits(sound(l), { shortest: 0, longest: 0, license }));
    expect(passing("")).toEqual([zero, by, nc]);
    expect(passing("commercial")).toEqual([zero, by]);
    expect(passing("cc0")).toEqual([zero]);
    expect([1, 2, 5].filter((d) => fits(sound(by, d), { shortest: 1.5, longest: 3, license: "" }))).toEqual([2]);
    expect(fits({ ...sound(by), previews: { "preview-hq-mp3": "https://example.com/a.mp3" } }, { shortest: 0, longest: 0, license: "" })).toBe(false);
  });
});
