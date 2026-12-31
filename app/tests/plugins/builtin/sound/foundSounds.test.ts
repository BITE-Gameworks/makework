// Which Freesound results a search shows.
import { expect, it, vi } from "vitest";
import type { SoundResult } from "../../../../src/core/userServer";
import { findSounds, hideAuthor, setCommercialOnly } from "../../../../src/plugins/builtin/sound/foundSounds";

const sound = (username: string, license = "https://creativecommons.org/licenses/by/4.0/"): SoundResult => ({
  name: "Rain", username, license, url: "https://freesound.org/people/x/sounds/1/", duration: 1, previews: { "preview-hq-mp3": "https://cdn.freesound.org/1.mp3" },
});
const nonCommercial = "http://creativecommons.org/licenses/by-nc/4.0/";

it("leaves out hidden authors and reads on for enough results", async () => {
  hideAuthor("spam", true);
  const search = vi.fn(async (_query: string, page: number) => ({ results: page === 1 ? Array.from({ length: 12 }, () => sound("spam")) : Array.from({ length: 7 }, () => sound("ada")), more: true }));
  expect(await findSounds(search, "rain", 1)).toMatchObject({ page: 2, more: true, results: { length: 7 } });
  search.mockResolvedValue({ results: [sound("spam")], more: true });
  expect(await findSounds(search, "rain", 1)).toMatchObject({ page: 4, results: [] });
  hideAuthor("spam", false);
  expect((await findSounds(search, "rain", 1)).results).not.toEqual([]);
});

it("leaves out non-commercial licenses, also from a server that doesn't filter", async () => {
  const search = vi.fn(async () => ({ results: [sound("a", nonCommercial), sound("b")], more: false }));
  expect((await findSounds(search, "rain", 1)).results).toHaveLength(2);
  setCommercialOnly(true);
  expect((await findSounds(search, "rain", 1)).results.map((r) => r.username)).toEqual(["b"]);
  expect(search).toHaveBeenLastCalledWith("rain", 1, true);
  setCommercialOnly(false);
});
