// What the shown code view does for the editor all views share (code/shown.ts).
import { expect, it } from "vitest";
import { createShown } from "../../../../src/plugins/builtin/code/shown";

it("goes to the view shown now, in whatever order views come and go", () => {
  const shown = createShown<() => string>();
  const a = () => "a", b = () => "b";
  const hideA = shown.give(a);
  const hideB = shown.give(b);
  hideA();
  expect(shown.current()?.()).toBe("b");
  hideB();
  expect(shown.current()).toBeNull();
  shown.give(a);
  // The view of a channel that was removed while another is shown.
  hideB();
  expect(shown.current()?.()).toBe("a");
});
