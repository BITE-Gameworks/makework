// Keeps the editor's hover box open for a mouse on its way into it, so that its "Quick Fix..." can be clicked. Monaco
// (0.57 and 0.58) closes it on the way, for the reasons below. What this reaches for is not in Monaco's typings:
// scripts/e2e moves a mouse into the box, to tell when an update changes it.
export function keepHoverBox(editor: any, popups: HTMLElement) {
  const hover = editor.getContribution("editor.contrib.contentHover");
  const content = hover?._getOrCreateContentWidget?.();
  const box = content?._contentHoverWidget;
  if (!box) return;
  // Monaco asks the box for a position it never sets, takes the box for closed, and so doesn't keep it for a mouse that
  // comes closer: a letter passed on the way, with nothing to say, closed it.
  Object.defineProperty(box, "position", { get: () => box.getPosition()?.position });
  // The popups are outside the editor's element, so going into the box counts as leaving the editor, which closes it
  // unless the mouse is already 3 px inside. Pointer events come before the mouse's own, in time to keep it.
  popups.addEventListener("pointerover", (event) => {
    const over = !!(event.target as Element).closest(".monaco-resizable-hover");
    hover.shouldKeepOpenOnEditorMouseMoveOrLeave = over;
    if (!over) return;
    // What the last moves over the code still have coming: closing the box, or showing another word's text in it.
    hover._cancelScheduler?.();
    const asked = content._hoverOperation?.options?.anchor, shown = content._currentResult?.options.anchor;
    if (asked && shown && !asked.equals(shown)) content._hoverOperation.cancel();
  });
  popups.addEventListener("pointerleave", () => (hover.shouldKeepOpenOnEditorMouseMoveOrLeave = false));
}
