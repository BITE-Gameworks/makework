import { For, Show, createMemo, createSignal, type JSX } from "solid-js";
import { Icon } from "../theme/icons";
import { homeChoice, setHomeChoice } from "../core/sidebar";
import TabUnderline from "../ui/TabUnderline";

export interface HomeCard {
  label: string;
  wide?: boolean;
  // The channel the card shows, for pinning and hiding it on the new tab.
  channel?: { workspaceId: string; id: number };
  render: () => JSX.Element;
}

export default function HomeCards(props: { cards: HomeCard[] }) {
  let deck!: HTMLDivElement;
  const [current, setCurrent] = createSignal<HomeCard>();
  const selected = () => props.cards.find((card) => card === current()) ?? props.cards[0];
  const small = createMemo(() => props.cards.filter((card) => !card.wide));
  function span(columns: number, index: number) {
    const remaining = small().length - Math.floor(index / columns) * columns;
    return 12 / Math.min(columns, remaining);
  }
  function scroll() {
    if (deck.scrollWidth <= deck.clientWidth) return;
    const middle = deck.getBoundingClientRect().left + deck.clientWidth / 2;
    const index = Array.from(deck.children).findIndex((child) => {
      const rect = child.getBoundingClientRect();
      return rect.left <= middle && rect.right >= middle;
    });
    if (index >= 0) setCurrent(props.cards[index]);
  }
  return <div class="home-page mw-fade-in">
    <Show when={props.cards.length > 1}>
      <nav class="settings-tabs home-tabs" aria-label="New tab sections">
        <For each={props.cards}>{(card, index) =>
          <button class="settings-tab" classList={{ active: selected() === card }} aria-current={selected() === card}
            onClick={() => deck.children[index()]?.scrollIntoView({ block: "nearest", inline: "center" })}>
            {card.label}
          </button>
        }</For>
        <TabUnderline active={selected()} />
      </nav>
    </Show>
    <div class="home-deck" ref={deck} onScroll={scroll}>
      <For each={props.cards}>{(card, index) =>
        <section class="home-card mw-box mw-fade-in" classList={{ wide: card.wide }} aria-label={card.label}
          style={card.wide ? {} : { "--two": span(2, index()), "--three": span(3, index()), "--four": span(4, index()) }}>
          {card.render()}
        </section>
      }</For>
    </div>
  </div>;
}

// Pin and hide buttons for a channel's card, beside its refresh and open buttons.
export function HomeCardActions(props: { workspaceId: string; channelId: number }) {
  const choice = () => homeChoice(props.workspaceId, props.channelId);
  return <>
    <button class="icon-button" classList={{ active: choice() === "pinned" }} aria-pressed={choice() === "pinned"}
      title={choice() === "pinned" ? "Unpin from new tab" : "Pin to new tab"} aria-label={choice() === "pinned" ? "Unpin from new tab" : "Pin to new tab"}
      onClick={() => setHomeChoice(props.workspaceId, props.channelId, "pinned")}>
      <Icon name={choice() === "pinned" ? "unpin" : "pin"} size={14} />
    </button>
    <Show when={choice() !== "pinned"}>
      <button class="icon-button" title="Hide from new tab" aria-label="Hide from new tab"
        onClick={() => setHomeChoice(props.workspaceId, props.channelId, "hidden")}>
        <Icon name={choice() === "hidden" ? "visible" : "hidden"} size={14} />
      </button>
    </Show>
  </>;
}
