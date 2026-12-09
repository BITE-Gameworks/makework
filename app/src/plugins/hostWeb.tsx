// The overview's web drawn for a channel view (ChannelContext.web), so built-ins and plugin packages share one.
import { createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { render } from "solid-js/web";
import { WebTools, createWebControls } from "../overview/controls";
import { edgesOf } from "../overview/links";
import Web, { type PanelHost } from "../overview/Web";
import { solidMount } from "./solid";
import type { ChannelContext, WebData, WebOptions } from "./types";

type Host = Pick<ChannelContext, "openSidePanel" | "toggleSidePanel" | "isSidePanelOpen"> & { workspaceId: string; channelId: number };

export function mountWeb(element: HTMLElement, host: Host, options: WebOptions): { set(data: WebData): void; dispose(): void } {
  const [data, setData] = createSignal<WebData>({ subjects: [], links: [], ready: false });
  const dispose = render(() => <HostWeb host={host} options={options} data={data()} />, element);
  return { set: setData, dispose };
}

function HostWeb(props: { host: Host; options: WebOptions; data: WebData }) {
  // eslint-disable-next-line solid/reactivity
  const { host, options } = props;
  const controls = createWebControls(`${host.workspaceId}:${host.channelId}`, () => props.data.subjects);
  const edges = createMemo(() => edgesOf(props.data.subjects.map((s) => s.id), props.data.links));
  const panels: PanelHost = {
    open: (key, title, view) => host.openSidePanel(title, solidMount(view), key),
    toggle: (key, title, view) => host.toggleSidePanel(key, title, solidMount(view)),
    isOpen: (key) => host.isSidePanelOpen(key),
  };
  let tools!: HTMLSpanElement;
  onMount(() => {
    const stop = options.tools?.(tools);
    if (typeof stop === "function") onCleanup(stop);
  });
  return (<>
    <div class="overview-tools">
      <WebTools controls={controls} noun={options.noun} />
      <span ref={tools} class="overview-own-tools" />
    </div>
    <Web workspaceId={host.workspaceId} subjects={props.data.subjects} edges={edges()} controls={controls} ready={props.data.ready}
      loading={options.loading} noun={options.noun} panels={panels} empty={options.empty} unlinked={options.unlinked}
      onOpen={options.onOpen} onMenu={options.onMenu} />
  </>);
}
