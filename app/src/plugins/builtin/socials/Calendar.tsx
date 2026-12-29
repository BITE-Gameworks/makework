import { For, createMemo, createSignal } from "solid-js";
import { now } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import AccountMark from "./AccountMark";
import { stateOf, timeOf, type Account, type Post } from "./model";

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const weekdays = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: "short" }));

// A month of posts by when they go or went out, weeks starting on Monday. A day's button starts a post for that day.
export default function Calendar(props: { posts: Post[]; accounts: Account[]; canEdit: boolean; onOpen: (post: Post) => void; onAdd: (day: Date) => void }) {
  const today = new Date();
  const [month, setMonth] = createSignal(new Date(today.getFullYear(), today.getMonth(), 1));
  const move = (by: number) => setMonth(new Date(month().getFullYear(), month().getMonth() + by, 1));
  const days = createMemo(() => {
    const first = month();
    const before = (first.getDay() + 6) % 7;
    const count = Math.ceil((before + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7) * 7;
    return Array.from({ length: count }, (_, i) => new Date(first.getFullYear(), first.getMonth(), 1 - before + i));
  });
  const byDay = createMemo(() => {
    const map = new Map<string, Post[]>();
    for (const post of props.posts.toReversed()) {
      const key = dayKey(new Date(timeOf(post)));
      map.set(key, [...(map.get(key) ?? []), post]);
    }
    return map;
  });
  return (
    <div class="socials-calendar">
      <header>
        <button type="button" class="icon-button" title="Month before" aria-label="Month before" onClick={() => move(-1)}><Icon name="back" /></button>
        <h3>{month().toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h3>
        <button type="button" class="icon-button" title="Month after" aria-label="Month after" onClick={() => move(1)}><Icon name="forward" /></button>
      </header>
      <div class="socials-month mw-box">
        <For each={weekdays}>{(name) => <span class="socials-weekday">{name}</span>}</For>
        <For each={days()}>{(day) => {
          const past = () => new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime() <= now();
          return (
            <div class="socials-day" classList={{ other: day.getMonth() !== month().getMonth(), today: dayKey(day) === dayKey(new Date(now())) }}>
              <button type="button" class="socials-day-number" disabled={!props.canEdit || past()} title={past() ? undefined : "Write a post for this day"} onClick={() => props.onAdd(day)}>{day.getDate()}</button>
              <For each={byDay().get(dayKey(day)) ?? []}>{(post) =>
                <button type="button" class={`socials-day-post ${stateOf(post, props.accounts, now())}`} title={post.title || post.text} onClick={() => props.onOpen(post)}>
                  <For each={post.targets.slice(0, 3)}>{(t) => { const a = props.accounts.find((x) => x.id === t.accountId); return a ? <AccountMark platform={a.platform} small /> : null; }}</For>
                  <span>{post.title || post.text || "No text"}</span>
                </button>
              }</For>
            </div>
          );
        }}</For>
      </div>
    </div>
  );
}
