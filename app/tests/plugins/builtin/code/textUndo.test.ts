import * as Y from "yjs";
import { expect, it } from "vitest";
import { undoOf } from "../../../../src/plugins/builtin/code/textUndo";

// Stands for the editor's binding, which is made anew each time the editor shows a text.
class Binding {
  constructor(private ytext: Y.Text) {}
  type(text: string) {
    this.ytext.doc!.transact(() => this.ytext.insert(this.ytext.length, text), this);
  }
}
const open = (ytext: Y.Text) => ({ binding: new Binding(ytext), undo: undoOf(ytext, Binding) });
const bodyOf = (text: string) => {
  const ytext = new Y.Doc().getText("body");
  ytext.insert(0, text);
  return ytext;
};

it("keeps each text's own steps while the editor shows another one", () => {
  const a = bodyOf("a"), b = bodyOf("b");
  const first = open(a);
  first.binding.type("1");
  first.undo.stopCapturing();
  open(b).binding.type("2");

  const again = open(a);
  again.binding.type("3");
  again.undo.undo();
  expect([a.toString(), b.toString()]).toEqual(["a1", "b2"]);
  again.undo.undo();
  expect([a.toString(), b.toString(), again.undo.canUndo()]).toEqual(["a", "b2", false]);
  open(a).undo.redo();
  open(a).undo.redo();
  expect(a.toString()).toBe("a13");
});

it("leaves alone what others typed meanwhile", () => {
  const ytext = bodyOf("a");
  open(ytext).binding.type("mine");
  ytext.doc!.transact(() => ytext.insert(0, "theirs "), "remote");
  open(ytext).undo.undo();
  expect(ytext.toString()).toBe("theirs a");
});

it("starts anew with a text made anew", () => {
  const ytext = bodyOf("a");
  const { binding, undo } = open(ytext);
  binding.type("1");
  ytext.doc!.destroy();
  expect(undoOf(bodyOf("a1"), Binding)).not.toBe(undo);
  expect(undoOf(bodyOf("a1"), Binding).canUndo()).toBe(false);
});
