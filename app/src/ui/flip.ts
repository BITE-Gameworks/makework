// Moving elements smoothly from where they were to where a layout change put them: note where they are (snapshot),
// change the layout, then play the move (flip). Only what was on screen moves; the rest just appears in place.
export type Snapshot = Map<Element, DOMRect>;

export function snapshot(container: HTMLElement): Snapshot {
  const shots: Snapshot = new Map();
  for (const child of container.children) {
    const box = child.getBoundingClientRect();
    if (box.bottom > 0 && box.top < innerHeight && box.width > 0) shots.set(child, box);
  }
  return shots;
}

export function flip(before: Snapshot, options: KeyframeAnimationOptions): void {
  for (const [child, was] of before) {
    if (!child.isConnected) continue;
    const now = child.getBoundingClientRect();
    const dx = was.left - now.left;
    const dy = was.top - now.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    child.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], options);
  }
}
