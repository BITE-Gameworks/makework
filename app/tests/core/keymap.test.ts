import { describe, expect, it } from "vitest";
import { chordLabel, createKeymap, eventChord, parseChord, pointerChord } from "../../src/core/keymap";

const key = (code: string, k: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ code, key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent;
const pointer = (pointerType: string, button: number, buttons = 0) =>
  ({ pointerType, button, buttons, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }) as PointerEvent;

describe("keymap", () => {
  it("names keys by their place, with modifiers first", () => {
    expect(eventChord(key("KeyZ", "z", { ctrlKey: true, shiftKey: true }))).toBe("Mod+Shift+Z");
    expect(eventChord(key("Digit1", "!", { shiftKey: true }))).toBe("Shift+1");
    expect(eventChord(key("BracketRight", "}", { shiftKey: true }))).toBe("Shift+]");
    expect(eventChord(key("Space", " "))).toBe("Space");
    expect(eventChord(key("F13", "F13"))).toBe("F13");
    expect(eventChord(key("ShiftLeft", "Shift", { shiftKey: true }))).toBeNull();
  });

  it("names pen and mouse buttons, but not the plain button", () => {
    expect(pointerChord(pointer("pen", 5, 32))).toBe("Pen eraser");
    expect(pointerChord(pointer("pen", 2, 2))).toBe("Pen button");
    expect(pointerChord(pointer("mouse", 1, 4))).toBe("Middle button");
    expect(pointerChord(pointer("pen", 0, 1))).toBeNull();
    expect(pointerChord(pointer("mouse", 2, 2))).toBeNull();
  });

  it("reads chords whose key is a plus sign", () => {
    expect(parseChord("Shift+Num+")).toEqual({ mods: ["Shift"], key: "Num+" });
    expect(chordLabel("Mod+Shift+ArrowUp")).toBe("Ctrl + Shift + Up");
  });

  it("finds actions by their keys, and keeps rebound keys apart from the defaults", () => {
    const map = createKeymap("test", "Test", [
      { id: "brush", label: "Brush", keys: ["B"] },
      { id: "size", label: "Size", keys: ["F"] },
    ]);
    expect(map.find(key("KeyB", "b"))).toBe("brush");
    expect(map.find(key("KeyB", "B", { shiftKey: true }))).toBeNull();
    map.set("brush", ["F13", "Pen button"]);
    expect(map.changed("brush")).toBe(true);
    expect(map.find(key("KeyB", "b"))).toBeNull();
    expect(map.find(key("F13", "F13"))).toBe("brush");
    expect(map.find(pointer("pen", 2, 2))).toBe("brush");
    expect(map.releases(key("KeyF", "f"), "size")).toBe(true);
    map.reset("brush");
    expect(map.changed("brush")).toBe(false);
    expect(map.keysOf("brush")).toEqual(["B"]);
  });
});
