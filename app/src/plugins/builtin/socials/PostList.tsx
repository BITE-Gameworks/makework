import { For, Match, Show, Switch, createSignal } from "solid-js";
import { copyText } from "../../../core/clipboard";
import { formatWhen, now, relativeTime } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import ConfirmPrompt from "../../../ui/ConfirmPrompt";
import { createProgressive } from "../../../ui/progressive";
import { saveBlob } from "../../../ui/saveBlob";
import type { ChannelContext } from "../../types";
import { AccountName } from "./AccountMark";
import { MediaThumb } from "./MediaThumb";
import { isDue, isEditable, outgoingTexts, stateOf, textFor, type Account, type Post, type Target } from "./model";
import { byHand, platformOf } from "./platforms/list";
import { stateNames } from "./stateNames";

export interface PostActions {
  edit(post: Post): void;
  duplicate(post: Post): void;
  remove(post: Post): void;
  // Sends, approves or retries.
  request(post: Post, targets: Target[]): void;
  stop(post: Post): void;
  posted(target: Target, link: string): void;
  // An unsure one that didn't go out after all.
  missing(target: Target): void;
}

function Numbers(props: { target: Target }) {
  return (
    <span class="socials-numbers">
      <For each={(["likes", "replies", "shares", "views"] as const).filter((key) => props.target[key] !== null)}>{(key) => <span>{props.target[key]!.toLocaleString()} {key}</span>}</For>
    </span>
  );
}

function ByHand(props: { post: Post; target: Target; account: Account; context: ChannelContext; actions: PostActions }) {
  const [link, setLink] = createSignal("");
  const platform = () => platformOf(props.account.platform)!;
  const parts = () => outgoingTexts(props.account.platform, textFor(props.post, props.target));
  const text = () => parts()[0];
  const page = () => platform().compose(text(), { server: props.account.config.server, title: props.post.title, handle: props.account.handle }) || props.account.url;
  const saveFiles = async () => {
    for (const m of props.post.media) {
      const blob = await props.context.files?.blob(m.url);
      if (blob) saveBlob(blob, m.name);
    }
  };
  return (
    <div class="socials-hand mw-fade-in">
      <Show when={page()} fallback={<button type="button" class="mw-button mw-box" onClick={() => void copyText(text(), "Text copied")}><Icon name="copy" size={14} />Copy text</button>}>
        <a class="mw-button mw-box" href={page()} target="_blank" rel="noreferrer" title="Copies the text too" onClick={() => void copyText(text(), "Text copied")}><Icon name="open-external" size={14} />Open {platform().label}</a>
      </Show>
      <Show when={props.post.title && platform().title}><button type="button" class="mw-button mw-box" onClick={() => void copyText(props.post.title, "Title copied")}><Icon name="copy" size={14} />Copy title</button></Show>
      <For each={parts().slice(1)}>{(part, i) => <button type="button" class="mw-button mw-box" onClick={() => void copyText(part, "Text copied")}><Icon name="copy" size={14} />Copy post {i() + 2}</button>}</For>
      <Show when={props.post.media.length && props.context.files}>
        <button type="button" class="mw-button mw-box" onClick={() => void saveFiles()}><Icon name="download" size={14} />Save files</button>
      </Show>
      <input class="mw-input mw-box" placeholder="Link to the post (optional)" aria-label="Link to the post" value={link()} onInput={(e) => setLink(e.currentTarget.value)} />
      <button type="button" class="mw-button mw-box primary" onClick={() => props.actions.posted(props.target, link())}>Posted</button>
    </div>
  );
}

export default function PostList(props: {
  posts: Post[]; accounts: Account[]; context: ChannelContext; canEdit: boolean; mayUse: (account: Account) => boolean; openId: number | null; actions: PostActions;
}) {
  const [deleting, setDeleting] = createSignal<number | null>(null);
  const list = createProgressive(() => props.posts, { from: "start", first: 30 });
  const accountOf = (id: number) => props.accounts.find((a) => a.id === id);
  return (
    <div class="socials-posts">
      <For each={list.shown()}>{(post) => {
        const state = () => stateOf(post, props.accounts, now());
        const waiting = () => post.targets.filter((t) => t.status === "waiting");
        const mine = () => waiting().filter((t) => {
          const account = accountOf(t.accountId);
          return account && !byHand(account, post.media) && !t.approval && props.mayUse(account);
        });
        const author = () => props.context.users.get(post.authorId).displayName;
        return (
          <article class="socials-post mw-box" classList={{ open: props.openId === post.id }} data-post={post.id}>
            <header>
              <span class={`socials-state ${state()}`}>{stateNames[state()]}</span>
              <span class="socials-when">{post.scheduledAt ? formatWhen(Date.parse(post.scheduledAt)) : relativeTime(post.createdAt)} · {author()}</span>
              <Show when={post.campaign}><span class="socials-campaign" title="Campaign"><Icon name="tag" size={12} />{post.campaign}</span></Show>
              <Show when={props.canEdit}>
                <span class="socials-post-tools">
                  <Show when={isEditable(post)}><button type="button" class="icon-button" title="Edit" aria-label="Edit" onClick={() => props.actions.edit(post)}><Icon name="rename" /></button></Show>
                  <button type="button" class="icon-button" title="Duplicate" aria-label="Duplicate" onClick={() => props.actions.duplicate(post)}><Icon name="copy" /></button>
                  <span class="mw-popover-anchor">
                    <button type="button" class="icon-button" title="Delete" aria-label="Delete" onClick={() => setDeleting(deleting() === post.id ? null : post.id)}><Icon name="delete" /></button>
                    <ConfirmPrompt open={deleting() === post.id} confirmLabel="Delete" onCancel={() => setDeleting(null)} onConfirm={() => { setDeleting(null); props.actions.remove(post); }}
                      question={post.targets.some((t) => t.status === "sent") ? "Delete this post here? It stays on the platforms." : "Delete this post?"} />
                  </span>
                </span>
              </Show>
            </header>
            <Show when={post.title}><h4>{post.title}</h4></Show>
            <p class="socials-post-text">{post.text}</p>
            <Show when={post.media.length}><div class="socials-thumbs"><For each={post.media}>{(m) => <MediaThumb media={m} files={props.context.files} />}</For></div></Show>
            <ul class="socials-targets">
              <For each={post.targets}>{(target) => {
                const account = () => accountOf(target.accountId);
                return (
                  <li>
                    <AccountName account={account()} />
                    <Show when={target.text !== null}><span class="socials-hint" title={target.text!}>own text</span></Show>
                    <Switch fallback={<span class="socials-hint">{target.status === "draft" ? "Draft" : target.approval || (account() && byHand(account()!, post.media)) ? "Ready" : "Waits for approval"}</span>}>
                      <Match when={target.status === "sent"}>
                        <Show when={target.url} fallback={<span>Posted</span>}><a class="socials-link" href={target.url} target="_blank" rel="noreferrer">Posted<Icon name="open-external" size={12} /></a></Show>
                        <Numbers target={target} />
                      </Match>
                      <Match when={target.status === "sending"}><span class="mw-spinner" /><span>Sending</span></Match>
                      <Match when={target.status === "failed" || target.status === "unsure"}>
                        <span class="socials-problem"><Icon name="warning" size={14} />{target.error}</span>
                        <Show when={props.canEdit}>
                          <Switch>
                            <Match when={target.status === "failed"}><button type="button" class="mw-button mw-box" onClick={() => props.actions.request(post, [target])}>Try again</button></Match>
                            <Match when={target.status === "unsure"}>
                              <button type="button" class="mw-button mw-box" onClick={() => props.actions.posted(target, "")}>It is out</button>
                              <button type="button" class="mw-button mw-box" onClick={() => props.actions.missing(target)}>It isn't</button>
                            </Match>
                          </Switch>
                        </Show>
                      </Match>
                    </Switch>
                    <Show when={props.canEdit && target.status === "waiting" && account() && byHand(account()!, post.media) && isDue(post, now())}>
                      <ByHand post={post} target={target} account={account()!} context={props.context} actions={props.actions} />
                    </Show>
                  </li>
                );
              }}</For>
            </ul>
            <Show when={props.canEdit && (mine().length || waiting().length || state() === "draft")}>
              <footer class="socials-buttons">
                <Show when={waiting().length}><button type="button" class="mw-button mw-box" onClick={() => props.actions.stop(post)}>Back to draft</button></Show>
                <Show when={mine().length}><button type="button" class="mw-button mw-box primary" onClick={() => props.actions.request(post, mine())}>Approve</button></Show>
                <Show when={state() === "draft"}><button type="button" class="mw-button mw-box primary" onClick={() => props.actions.edit(post)}>Finish it</button></Show>
              </footer>
            </Show>
          </article>
        );
      }}</For>
    </div>
  );
}
