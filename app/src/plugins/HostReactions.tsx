import { createEffect, onCleanup, onMount } from "solid-js";
import type { ChannelContext } from "./types";

// The app's reactions bar (ChannelContext.reactions), for views that may run as a plugin package.
export default function HostReactions(props: {
  context: Pick<ChannelContext, "reactions">;
  reactions: { code: string; count: number; users: number[] }[];
  placement?: "above" | "below";
  onToggle: (code: string) => void;
}) {
  let element!: HTMLSpanElement;
  onMount(() => {
    const view = props.context.reactions(element, { placement: props.placement, onToggle: (code) => props.onToggle(code) });
    createEffect(() => view.set(props.reactions));
    onCleanup(view.dispose);
  });
  return <span ref={element} class="host-reactions" />;
}
