// "Send to...": the channels that take what a channel shares (core/share.ts), to pick one. Looks and works like the
// quick switcher's list.
import { For, Show, createEffect, createMemo, createSignal, on } from "solid-js";
import Notice from "../ui/Notice";
import { userMessage } from "../api/client";
import { channelType } from "../core/channelTypes";
import { showToast } from "../core/notices";
import { closeShare, sendTo, shareChannels, shareLabel, shareRequest } from "../core/share";
import { narrow } from "../core/ui";
import { channelLabel, type Channel } from "../core/workspaces";
import { Icon } from "../theme/icons";
import Dialog from "../ui/Dialog";
import SearchBox from "../ui/SearchBox";
import "./QuickSwitcher.css";

const what = { link: "link", page: "page", text: "text", files: "file" } as const;

function ShareList(props: { workspaceId: string; item: NonNullable<ReturnType<typeof shareRequest>>["item"] }) {
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(0);
  const [sending, setSending] = createSignal(false);
  const [error, setError] = createSignal("");
  let list!: HTMLDivElement;
  const channels = createMemo(() => {
    const q = query().trim().toLowerCase();
    return shareChannels(props.workspaceId, props.item.kind)
      .filter((c) => !q || channelLabel(props.workspaceId, c).toLowerCase().includes(q) || channelType(c.type).label.toLowerCase().includes(q));
  });
  createEffect(on(query, () => setActive(0)));
  createEffect(on(active, (i) => list?.querySelector(`[data-row="${i}"]`)?.scrollIntoView({ block: "nearest" }), { defer: true }));

  const send = async (channel: Channel) => {
    if (sending()) return;
    setSending(true);
    setError("");
    try {
      const said = await sendTo(props.workspaceId, channel, props.item);
      closeShare();
      showToast(said);
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setSending(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const count = channels().length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (count) setActive((active() + (e.key === "ArrowDown" ? 1 : count - 1)) % count);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const channel = channels()[active()];
      if (channel) void send(channel);
    }
  };
  const title = () => {
    const item = props.item;
    return item.title || (item.kind === "text" ? item.text.slice(0, 80) : item.kind === "files" ? item.files.map((f) => f.file.name).join(", ") : item.url);
  };

  return (
    <div class="quick-switcher-list" role="presentation" onKeyDown={onKeyDown}>
      <p class="quick-switcher-hint muted hint">Sending {props.item.kind === "files" && props.item.files.length > 1 ? `${props.item.files.length} files of` : `the ${what[props.item.kind]}`} "{title()}"</p>
      <SearchBox workspaceId={props.workspaceId} operators={[]} value={query()} onInput={setQuery} focusOnShow={!narrow()} placeholder="Find a channel..." label="Find a channel" />
      <div ref={list} class="quick-switcher-rows mw-scroll-fade" role="listbox" aria-label="Channels">
        <For each={channels()}>
          {(channel, i) => (
            <button class="mw-list-row quick-switcher-row" classList={{ active: active() === i() }} role="option" aria-selected={active() === i()} data-row={i()}
              disabled={sending()} onMouseMove={() => setActive(i())} onClick={() => void send(channel)}>
              <Icon name={channelType(channel.type).icon} />
              <span class="quick-switcher-title">{channelLabel(props.workspaceId, channel)}</span>
              <span class="quick-switcher-detail muted">{shareLabel(channel) ?? channelType(channel.type).label}</span>
            </button>
          )}
        </For>
        <Show when={channels().length === 0}>
          <p class="view-note">{query().trim() ? "No channel matches." : `No channel here takes this. Make one that does, like a ${props.item.kind === "files" ? "socials" : "bookmarks"} channel.`}</p>
        </Show>
      </div>
      <Notice message={error()} onDismiss={() => setError("")} />
    </div>
  );
}

export default function ShareDialog() {
  return (
    <Dialog open={!!shareRequest()} title="Send to" onClose={closeShare} class="quick-switcher">
      <Show when={shareRequest()} keyed>
        {(request) => <ShareList workspaceId={request.workspaceId} item={request.item} />}
      </Show>
    </Dialog>
  );
}
