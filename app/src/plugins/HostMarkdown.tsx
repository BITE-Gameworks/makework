import { createEffect, onCleanup, onMount } from "solid-js";
import type { ChannelContext } from "./types";

// Markdown drawn by the app (ChannelContext.markdown), for views that may run as a plugin package.
export default function HostMarkdown(props: {
  context: Pick<ChannelContext, "markdown">; source: string; breaks?: boolean; class?: string;
  files?: NonNullable<Parameters<ChannelContext["markdown"]>[1]>["files"];
}) {
  let element!: HTMLDivElement;
  onMount(() => {
    const view = props.context.markdown(element, { breaks: props.breaks, files: props.files });
    createEffect(() => view.set(props.source));
    onCleanup(view.dispose);
  });
  return <div ref={element} class={props.class} />;
}
