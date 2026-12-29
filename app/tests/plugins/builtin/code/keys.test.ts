import { describe, expect, it } from "vitest";
import { deleteKeymap, historyKeymap, renameKeymap } from "../../../../src/core/keymap";
import { codeKeymap, filesKeymap } from "../../../../src/plugins/builtin/code/keys";

const press = (key: string, code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) =>
  ({ key, code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, metaKey: false }) as KeyboardEvent;

describe("the code view's keys", () => {
  it("are the ones other editors have", () => {
    expect(codeKeymap.find(press("E", "KeyE", { ctrl: true, shift: true }))).toBe("files");
    expect(codeKeymap.find(press("M", "KeyM", { ctrl: true, shift: true }))).toBe("problems");
    expect(codeKeymap.find(press("`", "Backquote", { ctrl: true }))).toBe("terminal");
    expect(codeKeymap.find(press("PageDown", "PageDown", { ctrl: true }))).toBe("next-file");
    expect(codeKeymap.find(press("PageUp", "PageUp", { ctrl: true }))).toBe("previous-file");
    expect(codeKeymap.find(press("F4", "F4", { ctrl: true }))).toBe("close-file");
    // Closes the app's own tab.
    expect(codeKeymap.find(press("w", "KeyW", { ctrl: true }))).toBeNull();
  });

  it("work on the list's selection", () => {
    expect(deleteKeymap.is(press("Delete", "Delete"), "delete")).toBe(true);
    expect(filesKeymap.find(press("x", "KeyX", { ctrl: true }))).toBe("cut");
    expect(filesKeymap.find(press("c", "KeyC", { ctrl: true }))).toBe("copy");
    expect(filesKeymap.find(press("v", "KeyV", { ctrl: true }))).toBe("paste");
    expect(filesKeymap.find(press("Escape", "Escape"))).toBe("cancel-cut");
    expect(filesKeymap.find(press("c", "KeyC", { ctrl: true, alt: true }))).toBe("copy-path");
    expect(filesKeymap.find(press("ArrowLeft", "ArrowLeft", { ctrl: true }))).toBe("collapse");
  });

  it("never mean two things at once", () => {
    const chords = [codeKeymap, filesKeymap, deleteKeymap, renameKeymap, historyKeymap].flatMap((map) => map.actions.flatMap((action) => action.keys));
    expect(new Set(chords).size).toBe(chords.length);
  });
});
