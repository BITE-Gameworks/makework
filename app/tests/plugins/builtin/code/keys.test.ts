import { expect, it } from "vitest";
import { deleteKeymap, historyKeymap, renameKeymap } from "../../../../src/core/keymap";
import { codeKeymap, filesKeymap } from "../../../../src/plugins/builtin/code/keys";

it("keeps the code view's shortcuts distinct from each other and the app's close-tab key", () => {
  const chords = [codeKeymap, filesKeymap, deleteKeymap, renameKeymap, historyKeymap].flatMap((map) => map.actions.flatMap((action) => action.keys));
  expect(new Set(chords).size).toBe(chords.length);
  expect(chords).not.toContain("Mod+W");
});
