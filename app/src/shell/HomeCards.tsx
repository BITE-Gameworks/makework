import { For, Show, createMemo, createSignal, type JSX } from "solid-js";
import TabUnderline from "../ui/TabUnderline";

export interface HomeCard {
  label: string;
  wide?: boolean;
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
