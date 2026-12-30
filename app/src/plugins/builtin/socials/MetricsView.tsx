import { For, Show, createMemo } from "solid-js";
import { formatWhen } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import { AccountName } from "./AccountMark";
import { bestTimes, campaignsOf, outPosts, perDay, postsIn, rateOf, slotName, summaryOf } from "./metrics";
import type { Account, Counts, Socials } from "./model";
import { audienceKinds, numberKeys, numberNames, partName, type NumberKey, type Numbers } from "./numbers";

const shown = (n: number | null | undefined) => (n === null || n === undefined ? "" : n.toLocaleString(undefined, { maximumFractionDigits: 1 }));
const change = (n: number | null) => (n === null ? "" : `${n > 0 ? "+" : ""}${n.toLocaleString()}`);
const countNames = { likes: "Likes", replies: "Replies", shares: "Shares", views: "Views" } as const;
const countKeys = Object.keys(countNames) as (keyof Counts)[];
const labelOf = (key: NumberKey) => (key in numberNames ? numberNames[key as keyof typeof numberNames] : key);
const mostParts = 8;

// How the accounts and their posts did in the last days. Dashboards draw the same numbers as graphs (datasets.ts).
export default function MetricsView(props: { socials: Socials; accounts: Account[]; days: number; now: number }) {
  const rows = createMemo(() => props.accounts.map((account) => ({ account, ...summaryOf(props.socials, account, props.days, props.now) })));
  const posts = createMemo(() => postsIn(outPosts(props.socials, props.accounts), props.days, props.now).slice(0, 100));
  // Only the columns some row has something in.
  const has = (list: { numbers: Numbers }[], skip: (key: NumberKey) => boolean) => numberKeys.filter((key) => !skip(key) && list.some((r) => r.numbers[key] !== undefined));
  const accountKeys = createMemo(() => has(rows(), (key) => key.startsWith("new_") || key === "gained" || key === "lost"));
  const postKeys = createMemo(() => has(posts(), (key) => key.startsWith("new_") || key === "lost"));
  const campaigns = createMemo(() => campaignsOf(outPosts(props.socials, props.accounts)));
  const times = createMemo(() => bestTimes(outPosts(props.socials, props.accounts), props.now));
  const audience = createMemo(() => props.accounts.flatMap((account) => props.socials.audience.filter((a) => a.accountId === account.id && audienceKinds[a.kind]).map((a) => {
    const parts = Object.entries(a.parts).map(([name, value]) => [partName(a.kind, name), value] as const).sort((x, y) => y[1] - x[1]);
    return { account, label: audienceKinds[a.kind], parts: parts.slice(0, mostParts), total: parts.reduce((sum, [, value]) => sum + value, 0) };
  })));
  return (
    <div class="socials-metrics">
      <p class="socials-hint">For graphs, make a Dashboard channel and choose this channel under Start from a channel.</p>
      <For each={props.accounts.filter((a) => a.config.analytics)}>{(a) => <p class="socials-problem"><Icon name="warning" size={14} />{a.handle}: its analytics can't be read. {a.config.analytics}</p>}</For>
      <h3>Accounts</h3>
      <div class="socials-table-wrap mw-scroll-fade">
        <table class="socials-table">
          <thead><tr>
            <th>Account</th><th>Followers</th><th>Change</th><th>Posts</th><For each={countKeys}>{(key) => <th>{countNames[key]}</th>}</For>
            <For each={accountKeys()}>{(key) => <th>{labelOf(key)}{perDay.has(key) ? ", a day" : ""}</th>}</For>
          </tr></thead>
          <tbody><For each={rows()}>{(r) =>
            <tr>
              <td><AccountName account={r.account} /></td><td>{shown(r.followers)}</td><td>{change(r.change)}</td><td>{r.posts}</td>
              <For each={countKeys}>{(key) => <td>{shown(r[key])}</td>}</For><For each={accountKeys()}>{(key) => <td>{shown(r.numbers[key])}</td>}</For>
            </tr>
          }</For></tbody>
        </table>
      </div>
      <h3>Posts, most reactions first</h3>
      <Show when={posts().length} fallback={<p class="view-note">Nothing was posted in these days.</p>}>
        <div class="socials-table-wrap mw-scroll-fade">
          <table class="socials-table">
            <thead><tr>
              <th>Post</th><th class="socials-left">Account</th><th>When</th><For each={countKeys}>{(key) => <th>{countNames[key]}</th>}</For><th title="Likes, replies and shares for each hundred who saw it">Reactions per 100</th>
              <For each={postKeys()}>{(key) => <th>{labelOf(key)}</th>}</For>
            </tr></thead>
            <tbody><For each={posts()}>{(p) =>
              <tr>
                <td class="socials-table-text" title={p.text}>
                  <Show when={p.url} fallback={p.text || "Post"}><a class="socials-link" href={p.url} target="_blank" rel="noreferrer"><span>{p.text || "Post"}</span><Icon name="open-external" size={12} /></a></Show>
                </td>
                <td><AccountName account={p.account} /></td><td>{formatWhen(Date.parse(p.at))}</td>
                <For each={countKeys}>{(key) => <td>{shown(p[key])}</td>}</For><td>{shown(rateOf(p))}</td><For each={postKeys()}>{(key) => <td>{shown(p.numbers[key])}</td>}</For>
              </tr>
            }</For></tbody>
          </table>
        </div>
      </Show>
      <Show when={campaigns().length}>
        <h3>Campaigns, of all time</h3>
        <div class="socials-table-wrap mw-scroll-fade">
          <table class="socials-table">
            <thead><tr><th>Campaign</th><th>Posts</th><For each={countKeys}>{(key) => <th>{countNames[key]}</th>}</For><th>Reactions a post</th></tr></thead>
            <tbody><For each={campaigns()}>{(c) => <tr><td>{c.name}</td><td>{c.posts}</td><For each={countKeys}>{(key) => <td>{shown(c[key])}</td>}</For><td>{shown(c.average)}</td></tr>}</For></tbody>
          </table>
        </div>
      </Show>
      <Show when={times().length}>
        <h3>Best times, by your own posts</h3>
        <ul class="socials-times"><For each={times()}>{(slot) => <li>{slotName(slot)} <span class="socials-hint">{slot.times.toFixed(1)} times the usual reactions, over {slot.posts} posts</span></li>}</For></ul>
      </Show>
      <Show when={audience().length}>
        <h3>Audience</h3>
        <div class="socials-audience">
          <For each={audience()}>{(a) =>
            <section class="mw-box">
              <header><strong>{a.label}</strong><AccountName account={a.account} /></header>
              <For each={a.parts}>{([name, value]) =>
                <div class="socials-part" style={{ "--share": a.total ? value / a.total : 0 }}><span>{name}</span><span>{Math.round((value / (a.total || 1)) * 100)}%</span></div>
              }</For>
            </section>
          }</For>
        </div>
      </Show>
    </div>
  );
}
