// The channel a board is connected to, such as the version control channel its work happens in: the button that picks
// it, and the picker that mentions something from it (a commit).
import { For, Show, createEffect, createMemo, createResource, createSignal, on } from "solid-js";
import { userMessage } from "../../../api/client";
import { Icon } from "../../../theme/icons";
import Dialog from "../../../ui/Dialog";
import { focusWhenShown } from "../../../ui/focus";
import Select from "../../../ui/Select";
import type { ChannelContext, ConnectableChannel, MenuEntry, SearchHit } from "../../types";
import type { Run } from "./actions";
import { connectChannel, createConnection, defaultMentionCount, loadMentionCount, saveMentionCount } from "./data";

export type Connection = ReturnType<typeof boardConnection>;

export function boardConnection(ctx: ChannelContext, run: Run) {
  const stored = createConnection(ctx.api, ctx.channel.id);
  const channel = (): ConnectableChannel | undefined => ctx.connectable?.list().find((c) => c.id === stored.value.connected);
  const connect = (id: number | null) => void run(() => connectChannel(ctx.api, ctx.channel.id, id));
  return {
    channel,
    available: () => (ctx.connectable?.list().length ?? 0) > 0,
    menu: (): MenuEntry[] => [
      ...(channel() ? [{ label: `Open ${channel()!.name}`, icon: "forward", action: () => ctx.openLink(channelLink(ctx, channel()!.id)) }, "separator" as const] : []),
      ...(ctx.connectable?.list() ?? []).map((c) => ({
        label: c.category ? `${c.category} / ${c.name}` : c.name, icon: c.id === channel()?.id ? "check" : c.icon, disabled: !ctx.can("edit_content"),
        action: () => c.id !== channel()?.id && connect(c.id),
      })),
      ...(channel() ? ["separator" as const, { label: "Disconnect", icon: "close", disabled: !ctx.can("edit_content"), action: () => connect(null) }] : []),
    ],
  };
}

// This channel's link with another channel's id.
const channelLink = (ctx: ChannelContext, id: number) => ctx.linkTo().replace(/\d+$/, String(id));

export function ConnectionButton(props: { context: ChannelContext; connection: Connection }) {
  const channel = () => props.connection.channel();
  return (
    <Show when={props.connection.available()}>
      <button class="tasks-connection mw-fade-in" classList={{ connected: !!channel() }}
        title={channel() ? `Connected to ${channel()!.name}: tasks can mention its ${channel()!.noun}s, and agents do the work there`
          : "Connect the version control channel this board's work happens in"}
        onClick={(e) => props.context.openContextMenu(e, props.connection.menu())}>
        <Icon name={channel()?.icon ?? "link"} size={14} /> {channel()?.name ?? "Connect"}
      </button>
    </Show>
  );
}

export function MentionPicker(props: {
  context: ChannelContext; connection: Connection; open: boolean; onPick: (hit: SearchHit) => void; onClose: () => void;
}) {
  const [query, setQuery] = createSignal("");
  const [count, setCount] = createSignal(loadMentionCount());
  createEffect(() => props.open && setQuery(""));
  const noun = () => props.connection.channel()?.noun ?? "commit";
  const channelId = createMemo(() => props.connection.channel()?.id);
  // Which branch to look in, "" for all.
  const [part, setPart] = createSignal("");
  createEffect(on(channelId, () => setPart(""), { defer: true }));
  const [parts] = createResource(
    () => props.open && channelId(),
    (id) => props.context.connectable!.parts?.(id).catch(() => null) ?? null,
  );
  const chosenPart = () => (parts.latest?.names.includes(part()) ? part() : "");
  const [hits] = createResource(
    () => props.open && props.connection.channel() && { id: props.connection.channel()!.id, query: query(), count: count(), part: chosenPart() || undefined },
    async (ask) => ({ list: await props.context.connectable!.recent(ask.id, ask.query, ask.count, ask.part) }),
  );
  const list = () => (hits.error ? [] : hits.latest?.list ?? []);
  const pick = (hit: SearchHit) => {
    props.onPick(hit);
    props.onClose();
  };
  return (
    <Dialog open={props.open} title={`Mention a ${noun()}`} onClose={props.onClose}>
      <div class="tasks-mention">
        <div class="tasks-mention-tools">
          <label class="tasks-search mw-box"><Icon name="search" size={14} />
            <input type="search" ref={focusWhenShown} value={query()} placeholder={`Search ${noun()}s`} aria-label={`Search ${noun()}s`}
              onInput={(e) => setQuery(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && list()[0] && pick(list()[0])} />
          </label>
          <Show when={parts.latest}>
            {(from) => (
              <Select label={`Look in which ${from().noun}`} value={chosenPart()} onChange={setPart} search={from().names.length > 8}
                options={[{ value: "", label: `All ${from().plural}` }, ...from().names.map((name) => ({ value: name, label: name }))]} />
            )}
          </Show>
          <label class="tasks-mention-count">Last
            <input class="mw-input mw-box" type="number" min="1" max="5000" value={count()} aria-label={`How many of the newest ${noun()}s to look through`}
              onChange={(e) => {
                const next = Math.min(5000, Math.max(1, Math.round(Number(e.currentTarget.value)) || defaultMentionCount));
                e.currentTarget.value = String(next);
                setCount(next);
                saveMentionCount(next);
              }} />
          </label>
        </div>
        <ul class="tasks-mention-list mw-scroll-fade">
          <For each={list()}>
            {(hit) => (
              <li>
                <button onClick={() => pick(hit)}>
                  <span class="tasks-mention-title">{hit.title}</span>
                  <span class="tasks-mention-detail">{hit.detail}</span>
                </button>
              </li>
            )}
          </For>
        </ul>
        <Show when={hits.error}><p class="warning">{userMessage(hits.error)}</p></Show>
        <Show when={!hits.loading && !hits.error && list().length === 0}>
          <p class="hint">{query().trim() ? `None of the last ${count()} ${noun()}s match.` : `${props.connection.channel()?.name} has no ${noun()}s yet.`}</p>
        </Show>
      </div>
    </Dialog>
  );
}

export const mentionMarkdown = (hit: SearchHit) => `[${hit.title.replace(/[[\]]/g, "")}](${hit.url})`;
