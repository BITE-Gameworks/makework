import { createMemo, createSignal, mapArray, onCleanup } from "solid-js";
import { linkContext } from "../core/links";
import { openChannel } from "../core/navigation";
import { narrow } from "../core/ui";
import { channelLabel, isConnected, workspaceApi, workspaces, type Channel } from "../core/workspaces";
import { channelDatasets } from "../plugins/datasets";
import MountPoint from "../plugins/MountPoint";
import { homeCardFor } from "../plugins/registry";
import { Icon } from "../theme/icons";
import { previewCards, previewSources } from "./ChannelPreviews";
import HomeCards, { type HomeCard } from "./HomeCards";
import { SwitcherList } from "./QuickSwitcher";

function channelCard(workspaceId: string, channel: Channel): HomeCard {
  const provider = homeCardFor(channel.type)!;
  const open = () => openChannel(workspaceId, channel.id);
  return {
    get label() { return channelLabel(workspaceId, channel); },
    wide: provider.wide,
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

export default function NewTab() {
  const byWorkspace = mapArray(() => workspaces.order, workspaceCards);
  const picker: HomeCard = {
    label: "Go to",
    render: () => <div class="home-picker view">
      <header class="view-header"><h2 class="view-title"><Icon name="search" />Go to</h2></header>
      <SwitcherList focusOnShow={!narrow()} />
    </div>,
  };
  const cards = createMemo(() => {
    const channels = byWorkspace().flatMap((list) => list());
    return [picker, ...channels.filter((c) => !c.wide), ...channels.filter((c) => c.wide)];
  });
  return <HomeCards cards={cards()} />;
}
