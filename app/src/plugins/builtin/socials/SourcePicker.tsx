import { For, Show, createResource, createSignal } from "solid-js";
import { Icon } from "../../../theme/icons";
import Popover from "../../../ui/Popover";
import SearchField from "../../../ui/SearchField";
import Select from "../../../ui/Select";
import type { ChannelContext, MadeFrom, SourceItem } from "../../types";

const mostShown = 60;
const usable = (item: SourceItem) => item.kind === "file" && /^(image|video)\//.test(item.mime);

// Takes pictures and videos from the workspace's other channels (Image, Design, Files): the version there is now.
export default function SourcePicker(props: { context: ChannelContext; disabled: boolean; onPick: (file: File, from: MadeFrom) => Promise<void>; onError: (e: unknown) => void }) {
  const [open, setOpen] = createSignal(false);
  const [chosen, setChosen] = createSignal<number | null>(null);
  const [query, setQuery] = createSignal("");
  const [busy, setBusy] = createSignal<number | null>(null);
  const sources = () => props.context.sources;
  const channels = () => sources()?.channels().filter((c) => c.id !== props.context.channel.id) ?? [];
  const channelId = () => (channels().some((c) => c.id === chosen()) ? chosen() : channels()[0]?.id ?? null);
  const [items] = createResource(() => (open() ? channelId() : null), (id) => sources()!.list(id).then((list) => list.filter(usable), () => [] as SourceItem[]));
  const found = () => (items() ?? []).filter((i) => i.name.toLowerCase().includes(query().trim().toLowerCase()));
  const pick = async (item: SourceItem) => {
    const from = channelId();
    if (from === null || busy() !== null) return;
    setBusy(item.id);
    try {
      const ready = await sources()!.ready(from, item.id);
      const blob = await props.context.files?.blob(ready.url);
      if (!blob) throw new Error(`${item.name} isn't on this device yet. Try again in a moment.`);
      setOpen(false);
      await props.onPick(new File([blob], ready.name, { type: ready.mime }), { channelId: from, itemId: item.id, how: "" });
    } catch (e) {
      props.onError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Show when={channels().length}>
      <span class="mw-popover-anchor">
        <button type="button" class="mw-button mw-box" disabled={props.disabled} aria-expanded={open()} onClick={() => setOpen(!open())}><Icon name="channel-files" size={16} />From a channel</button>
        <Popover open={open()} onClose={() => setOpen(false)} label="Files from a channel" placement="above">
          <div class="socials-sources">
            <Select label="Channel" value={channelId()} options={channels().map((c) => ({ value: c.id, label: c.name, detail: c.category }))} onChange={(id) => setChosen(id)} />
            <SearchField value={query()} onInput={setQuery} placeholder="Search" label="Search files" />
            <div class="socials-source-list mw-scroll-fade">
              <Show when={!items.loading} fallback={<p class="socials-hint">Loading...</p>}>
                <For each={found().slice(0, mostShown)} fallback={<p class="socials-hint">No pictures or videos here.</p>}>{(item) =>
                  <button type="button" class="mw-list-row" disabled={busy() !== null} onClick={() => void pick(item)}>
                    <Show when={busy() === item.id} fallback={<Icon name={item.mime.startsWith("video/") ? "channel-video" : "channel-paint"} size={16} />}><span class="mw-spinner" /></Show><span>{item.name}</span>
                  </button>
                }</For>
                <Show when={found().length > mostShown}><p class="socials-hint">And {found().length - mostShown} more. Search to find them.</p></Show>
              </Show>
            </div>
          </div>
        </Popover>
      </span>
    </Show>
  );
}
