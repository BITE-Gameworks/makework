import { createMemo, createResource, createSignal, mapArray, onCleanup, Show, untrack } from "solid-js";
import { channelActivity } from "../core/channelActivity";
import { homeChoice } from "../core/sidebar";
import { linkContext } from "../core/links";
import { lastWorkspaceId, openChannel } from "../core/navigation";
import { narrow } from "../core/ui";
import { channelLabel, isConnected, workspaceApi, workspaces, type Channel } from "../core/workspaces";
import { channelDatasets } from "../plugins/datasets";
import MountPoint from "../plugins/MountPoint";
import { homeCardFor } from "../plugins/registry";
import { Icon } from "../theme/icons";
import { previewCards, previewSources } from "./ChannelPreviews";
import HomeCards, { HomeCardActions, type HomeCard } from "./HomeCards";
import { SwitcherList } from "./QuickSwitcher";

function channelCard(workspaceId: string, channel: Channel): HomeCard {
  const provider = homeCardFor(channel.type)!;
  const open = () => openChannel(workspaceId, channel.id);
  return {
    get label() { return channelLabel(workspaceId, channel); },
    wide: provider.wide,
    channel: { workspaceId, id: channel.id },
    render: () => {
      const [active, setActive] = createSignal(false);
      const mount = provider.render({
        channel: linkContext(workspaceId, channel).channel,
        api: workspaceApi(workspaceId).plugin(channel.type, active),
        datasets: channelDatasets(workspaceId), active, open,
      });
      return <div class="home-channel-card">
        <header class="view-header">
          <h2 class="view-title"><Icon name={provider.icon} />{provider.label}</h2>
          <button class="home-source" onClick={open} title="Open channel">
            <strong>{channelLabel(workspaceId, channel)}</strong>
            <small class="muted">{workspaces.byId[workspaceId]?.info.name}</small>
            <Icon name="open-external" size={14} />
          </button>
          <div class="home-card-actions"><HomeCardActions workspaceId={workspaceId} channelId={channel.id} /></div>
        </header>
        <MountPoint class="home-card-body" mount={(el) => {
          const observer = new IntersectionObserver(([entry]) => setActive(entry.isIntersecting));
          observer.observe(el);
          onCleanup(() => observer.disconnect());
          return mount(el);
        }} />
      </div>;
    },
  };
}

function workspaceCards(workspaceId: string) {
  const workspace = workspaces.byId[workspaceId];
  const previews = createMemo(() => previewSources(workspaceId));
  const lists = mapArray(previews, previewCards);
  const extra = mapArray(() => {
    if (workspace?.status !== "ready" || !isConnected(workspaceId)) return [];
    const types = new Set(workspace.channels.map((c) => c.type));
    const available = new Set([...types].filter(homeCardFor));
    return workspace.channels.filter((channel) => available.has(channel.type));
  }, (channel) => channelCard(workspaceId, channel));
  return () => [...lists().flatMap((cards) => cards()), ...extra()];
}

// Read once per new tab: what was active a moment ago is good enough for choosing cards.
function activityOf(workspaceId: string) {
  const [times] = createResource(() => workspaces.byId[workspaceId]?.status === "ready" || undefined,
    () => channelActivity(workspaceId).catch(() => null));
  return times;
}

export default function NewTab() {
  const [showAll, setShowAll] = createSignal(false);
  // The open workspace first. Other workspaces only when they were ready as the tab opened, so cards don't appear
  // while the member reads as background checks bring workspaces in; Show all lists everything.
  const here = untrack(lastWorkspaceId);
  const readyAtOpen = new Set(untrack(() => workspaces.order.filter((id) => workspaces.byId[id]?.status === "ready" && isConnected(id))));
  const listed = () => {
    const ids = showAll() ? workspaces.order : workspaces.order.filter((id) => id === here || readyAtOpen.has(id));
    return [...ids.filter((id) => id === here), ...ids.filter((id) => id !== here)];
  };
  const byWorkspace = mapArray(listed, workspaceCards);
  const activity = mapArray(() => workspaces.order, (id) => ({ id, times: activityOf(id) }));
  // Pinned channels always; hidden ones never; the rest only when they had content changed recently. Where the
  // workspace keeps no log on this device nothing is known to be quiet, so its channels show.
  const shown = (card: HomeCard) => {
    if (!card.channel || showAll()) return true;
    const { workspaceId, id } = card.channel;
    const choice = homeChoice(workspaceId, id);
    if (choice) return choice === "pinned";
    const times = activity().find((a) => a.id === workspaceId)?.times;
    if (times?.loading) return false;
    const known = times?.();
    return !known || known.has(id);
  };
  const rank = (c: HomeCard) => !c.channel ? 2
    : (homeChoice(c.channel.workspaceId, c.channel.id) === "pinned" ? 0 : 1) * 2 + (c.channel.workspaceId === here ? 0 : 1);
  const pinnedFirst = (cards: HomeCard[]) => cards.map((card, i) => ({ card, i })).sort((a, b) => rank(a.card) - rank(b.card) || a.i - b.i).map((x) => x.card);
  const all = createMemo(() => byWorkspace().flatMap((list) => list()));
  const left = createMemo(() => all().filter((c) => c.channel && !shown(c)).length);
  const picker: HomeCard = {
    label: "Go to",
    render: () => <div class="home-picker view">
      <header class="view-header">
        <h2 class="view-title"><Icon name="search" />Go to</h2>
        <Show when={showAll() || left() > 0}>
          <button class="mw-button mw-box" onClick={() => setShowAll(!showAll())}
            title="Hidden channels and channels without changes in the past week">
            {showAll() ? "Show fewer" : `Show all (${left()} more)`}
          </button>
        </Show>
      </header>
      <SwitcherList focusOnShow={!narrow()} />
    </div>,
  };
  const cards = createMemo(() => {
    const channels = pinnedFirst(all().filter(shown));
    return [picker, ...channels.filter((c) => !c.wide), ...channels.filter((c) => c.wide)];
  });
  return <HomeCards cards={cards()} />;
}
