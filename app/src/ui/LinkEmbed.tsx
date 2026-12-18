import { Show, createMemo, onCleanup } from "solid-js";
import { linkContext, parseLink } from "../core/links";
import { findChannel } from "../core/workspaces";
import { linkProvidersIn } from "../plugins/registry";
import LinkChip from "./LinkChip";
import "./LinkEmbed.css";

// A link embedded in markdown (`![label](link)`) drawn by its channel type's LinkProvider.embed; a link chip
// when the type can't draw it or the channel is out of reach.
export default function LinkEmbed(props: { url: string; label: string }) {
  const mount = createMemo(() => {
    const ref = parseLink(props.url);
    const channel = ref && findChannel(ref.workspaceId, ref.channelId);
    if (!ref?.target || !channel) return null;
    for (const { provider, apiType } of linkProvidersIn(channel.type)) {
      const drawn = provider.embed?.(ref.target, linkContext(ref.workspaceId, channel, apiType), props.label);
      if (drawn) return drawn;
    }
    return null;
  });
  return (
    <Show when={mount()} keyed fallback={<LinkChip url={props.url} label={props.label} />}>
      {(draw) => (
        <div class="mw-link-embed" ref={(el) => {
          const stop = draw(el);
          onCleanup(() => typeof stop === "function" && stop());
        }} />
      )}
    </Show>
  );
}
