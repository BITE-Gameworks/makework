import { createEffect, onCleanup, onMount } from "solid-js";
import type { CursorPoint } from "../core/presence";
import type { ChannelContext } from "./types";

// Other members' cursors, drawn by the app (ChannelContext.cursors.draw) and moved again whenever `view` changes.
export default function HostCursors(props: { context: Pick<ChannelContext, "cursors">; toScreen: (at: CursorPoint) => CursorPoint; view: () => unknown }) {
  let element!: HTMLDivElement;
  onMount(() => {
    const cursors = props.context.cursors.draw(element, (at) => props.toScreen(at));
    createEffect(() => {
      props.view();
      cursors.redraw();
    });
    onCleanup(cursors.remove);
  });
  return <div ref={element} class="host-cursors" />;
}
