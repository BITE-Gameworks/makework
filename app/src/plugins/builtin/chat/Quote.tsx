import { createResource, onCleanup } from "solid-js";
import { linkUrl, openLink } from "../../../core/links";
import MessageQuote from "../../../messaging/MessageQuote";
import type { QuoteKind } from "../../../messaging/quotes";
import Avatar from "../../../ui/Avatar";
import { solidMount } from "../../solid";
import type { LinkContext, LinkTarget, Mount } from "../../types";
import { getMessage } from "./data";

// A message embedded in another (a reply or a forward), read again whenever it changes.
function ChatQuote(props: { context: LinkContext; target: LinkTarget; kind: QuoteKind }) {
  const id = Number(props.target.id);
  const [message, { refetch }] = createResource(() => getMessage(props.context.api, id).catch(() => null));
  onCleanup(props.context.api.onEvent((event) => {
    if (event.table === "chat_messages" && event.ids.includes(id)) void refetch();
  }));
  const shown = () => {
    const m = message();
    return m && !m.deleted ? m : null;
  };
  const author = () => props.context.users.get(shown()!.authorId);
  return (
    <MessageQuote kind={props.kind} missing={!message.loading && !shown()}
      author={shown() ? author().displayName : undefined} body={shown()?.body}
      avatar={shown() ? <Avatar user={author()} size={16} /> : undefined}
      mentions={(who) => typeof who === "number"
        ? { name: props.context.users.get(who).displayName, me: who === props.context.users.me() } : undefined}
      where={props.kind === "Forwarded" ? `#${props.context.channel.name}` : undefined}
      onOpen={() => openLink(linkUrl({ workspaceId: props.context.workspace.id, channelId: props.context.channel.id, target: props.target }))} />
  );
}

// LinkProvider.embed for chat: messages embedded as replies and forwards.
export function quoteEmbed(target: LinkTarget, context: LinkContext, label: string): Mount | null {
  if (target.kind !== "message") return null;
  const kind: QuoteKind = label === "Forwarded" ? "Forwarded" : "Reply";
  return solidMount(() => <ChatQuote context={context} target={target} kind={kind} />);
}
