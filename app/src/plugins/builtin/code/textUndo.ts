// What can be undone in each open text. It belongs to the text and not to the editor, so it is still there when the
// editor shows the text again, and it goes away with the text's document.
import * as Y from "yjs";

const managers = new WeakMap<Y.Text, Y.UndoManager>();

// `binding`: the class that writes what is typed here into the text. Yjs takes a class for all of its instances, and
// each time the editor shows the text it makes a new one. What others type has another origin, so it is never undone.
export function undoOf(ytext: Y.Text, binding: new (...args: any[]) => unknown): Y.UndoManager {
  let manager = managers.get(ytext);
  if (!manager) managers.set(ytext, (manager = new Y.UndoManager(ytext, { trackedOrigins: new Set([binding]) })));
  return manager;
}
