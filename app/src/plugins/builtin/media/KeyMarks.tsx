import { For } from "solid-js";
import { near, type Key } from "./keyframes";

// The keys of one value on a lane as long as `length` seconds. A click goes to a key; dragging it moves it in time.
export default function KeyMarks(props: {
  keys: readonly Key<number | string>[]; length: number; time: number; canEdit: boolean;
  // The time under a point of the screen, on the grid keys go to.
  timeAt(clientX: number): number;
  title(key: Key<number | string>): string;
  onSeek(time: number): void;
  onMove(from: number, to: number): void;
}) {
  const place = (t: number) => `${(t / props.length) * 100}%`;
  function drag(e: PointerEvent & { currentTarget: HTMLElement }, from: number) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    props.onSeek(from);
    let to = from;
    const move = (m: PointerEvent) => {
      to = props.timeAt(m.clientX);
      el.style.left = place(to);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (near(to, from) || !props.canEdit) el.style.left = place(from);
      else props.onMove(from, to);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  return (
    <For each={props.keys}>{(k) =>
      <span class="media-key" classList={{ here: near(k.t, props.time), step: k.ease === "step" }} title={props.title(k)}
        style={{ left: place(k.t) }} onPointerDown={(e) => drag(e, k.t)} />
    }</For>
  );
}
