import { Show, type JSX } from "solid-js";
import Markdown, { type MentionLookup } from "../markdown/Markdown";
import { Icon } from "../theme/icons";
import { withoutQuotes, type QuoteKind } from "./quotes";
import "./MessageQuote.css";

// A quoted message inside another one (a reply or a forward): who wrote it and the start of its text, as it is now.
// Clicking it shows the message. `missing` when it was deleted or can't be read here.
export default function MessageQuote(props: {
  kind: QuoteKind;
  author?: string;
  color?: string;
  body?: string;
  missing?: boolean;
  where?: string;
  onOpen?: () => void;
  avatar?: JSX.Element;
  mentions?: MentionLookup;
}) {
  return (
    <button type="button" class="mw-message-quote mw-box" classList={{ missing: !!props.missing }} disabled={!props.onOpen}
      title={props.kind === "Reply" ? "Show the message this replies to" : "Show the forwarded message"} onClick={() => props.onOpen?.()}>
      <span class="mw-message-quote-head">
        <Icon name={props.kind === "Reply" ? "replied-to" : "share-to"} size={13} />
        <Show when={!props.missing} fallback={<span class="muted">{props.kind === "Reply" ? "Replying to a message that is gone" : "Forwarded message is gone or out of reach"}</span>}>
          {props.avatar}
          <b style={props.color ? { color: props.color } : undefined}>{props.author}</b>
          <Show when={props.where}><span class="muted">in {props.where}</span></Show>
        </Show>
      </span>
      <Show when={!props.missing && props.body !== undefined}>
        <Markdown class="mw-message-quote-body" source={withoutQuotes(props.body!)} breaks mentions={props.mentions} />
      </Show>
    </button>
  );
}
