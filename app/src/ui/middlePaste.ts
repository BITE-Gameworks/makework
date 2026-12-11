// Linux pastes the selected text (or image) on a middle click, which pans canvases. A paste this soon after the middle
// button went down or up came from it, not from Ctrl+V.
let middleAt = -Infinity;
let listening = false;

function onMiddle(e: PointerEvent) {
  if (e.button === 1) middleAt = performance.now();
}

export function watchMiddleButton(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("pointerdown", onMiddle, true);
  window.addEventListener("pointerup", onMiddle, true);
}

export const pastedByMiddleClick = () => performance.now() - middleAt < 500;
