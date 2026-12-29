import { For, Show, createMemo, createSignal } from "solid-js";
import { localDateTimeInput } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import { autoGrow } from "../../../ui/autoGrow";
import { Checkbox } from "../../../ui/Checkbox";
import Collapse from "../../../ui/Collapse";
import { DropHint, createFileDrop } from "../../../ui/FileDrop";
import Select from "../../../ui/Select";
import Combobox from "../../../ui/Combobox";
import type { ChannelContext, MadeFrom } from "../../types";
import AccountMark from "./AccountMark";
import { adapt, describePicture } from "./ai";
import { MediaThumb } from "./MediaThumb";
import { nextIn, slotName, type TimeSlot } from "./metrics";
import Preview from "./Preview";
import SourcePicker from "./SourcePicker";
import type { Draft, DraftMedia, DraftTarget } from "./data";
import { keepMedia } from "./keepMedia";
import { adviceFor, longestOf, maxTextOf, outgoingTexts, problemsFor, type Account } from "./model";
import { byHand, platformOf } from "./platforms/list";

const privacyNames: Record<string, string> = {
  public: "Everyone", unlisted: "People with the link", private: "Only the account",
  PUBLIC_TO_EVERYONE: "Everyone", MUTUAL_FOLLOW_FRIENDS: "Friends", FOLLOWER_OF_CREATOR: "Followers", SELF_ONLY: "Only the account",
};
const privacyOf = (account: Account) => (byHand(account) ? [] : account.platform === "youtube" ? ["public", "unlisted", "private"] : account.platform === "tiktok" ? account.config.privacy ?? [] : []);
const hourMs = 3600_000;

// Writing one post for several accounts. It changes the draft it is given; saving and sending are the view's.
export default function Composer(props: {
  draft: Draft; accounts: Account[]; context: ChannelContext; campaigns: string[]; times: TimeSlot[]; mayUse: (account: Account) => boolean; busy: boolean;
  onChange: (draft: Draft) => void; onSave: () => void; onPost: () => void; onClose: () => void; onError: (e: unknown) => void;
}) {
  const [uploading, setUploading] = createSignal(false);
  const [previewing, setPreviewing] = createSignal<number[]>([]);
  // What the AI works on: "adapt", or a picture's url.
  const [thinking, setThinking] = createSignal<string | null>(null);
  const files = () => props.context.files;
  const ai = () => (props.context.ai?.on("text") ? props.context.ai : undefined);
  const think = async (what: string, work: () => Promise<void>) => {
    setThinking(what);
    try {
      await work();
    } catch (e) {
      props.onError(e);
    } finally {
      setThinking(null);
    }
  };
  const adaptAll = () => think("adapt", async () => {
    const texts = await adapt(ai()!, props.draft.text, chosen());
    change({ targets: props.draft.targets.map((t) => ({ ...t, text: texts.get(t.accountId) ?? t.text })) });
  });
  const describe = (url: string) => think(url, async () => {
    const blob = await files()?.blob(url);
    if (!blob) throw new Error("That picture isn't on this device yet.");
    const alt = await describePicture(ai()!, blob);
    change({ media: props.draft.media.map((m) => (m.url === url ? { ...m, alt } : m)) });
  });
  const change = (values: Partial<Draft>) => props.onChange({ ...props.draft, ...values });
  const targetOf = (id: number) => props.draft.targets.find((t) => t.accountId === id);
  const chosen = createMemo(() => props.accounts.filter((a) => targetOf(a.id)));
  const setTarget = (id: number, values: Partial<DraftTarget>) => change({ targets: props.draft.targets.map((t) => (t.accountId === id ? { ...t, ...values } : t)) });
  const toggle = (id: number) => change({ targets: targetOf(id) ? props.draft.targets.filter((t) => t.accountId !== id) : [...props.draft.targets, { accountId: id, text: null, options: {} }] });
  const problems = (account: Account) => problemsFor(props.draft, targetOf(account.id)!, account);
  const titled = () => chosen().some((a) => platformOf(a.platform)!.title);
  const ready = () => chosen().length > 0 && !chosen().some((a) => problems(a).length) && !(props.draft.scheduledAt && Date.parse(props.draft.scheduledAt) < Date.now());
  const asks = () => chosen().some((a) => !byHand(a, props.draft.media) && !props.mayUse(a));

  const add = async (added: File[], from: MadeFrom | null = null) => {
    const kept = files();
    if (!kept || !added.length) return;
    setUploading(true);
    try {
      for (const file of added) {
        const media = await keepMedia(kept, file, from);
        if (media) change({ media: [...props.draft.media, media] });
      }
    } catch (e) {
      props.onError(e);
    } finally {
      setUploading(false);
    }
  };
  // Where a file came from, while its channel is there to make it again.
  const [renewing, setRenewing] = createSignal<string | null>(null);
  const sourceOf = (m: DraftMedia) => {
    const sources = props.context.sources;
    return m.source && sources?.remake ? sources.channels().find((c) => c.id === m.source!.channelId) : undefined;
  };
  const renew = async (m: DraftMedia) => {
    setRenewing(m.url);
    try {
      const { channelId, itemId, how } = m.source!;
      const fresh = await keepMedia(files()!, await props.context.sources!.remake!(channelId, itemId, how), m.source);
      if (fresh) change({ media: props.draft.media.map((other) => (other.url === m.url ? { ...fresh, alt: other.alt } : other)) });
    } catch (e) {
      props.onError(e);
    } finally {
      setRenewing(null);
    }
  };
  const drop = createFileDrop((data) => void add([...data.files]));
  let picker!: HTMLInputElement;
  const move = (index: number, by: number) => {
    const media = [...props.draft.media];
    media.splice(index + by, 0, ...media.splice(index, 1));
    change({ media });
  };

  return (
    <div class="socials-composer" {...drop.on}>
      <DropHint show={drop.over()} label="Add to the post" />
      <header class="socials-pane-head">
        <h3>{props.draft.id === null ? "New post" : "Edit post"}</h3>
        <button type="button" class="icon-button" title="Close, keeping what you wrote" aria-label="Close" onClick={props.onClose}><Icon name="close" /></button>
      </header>
      <div class="socials-composer-body mw-scroll-fade">
        <div class="socials-chips" role="group" aria-label="Post to">
          <For each={props.accounts}>{(a) =>
            <button type="button" class="mw-choice mw-box socials-chip" aria-pressed={!!targetOf(a.id)} classList={{ selected: !!targetOf(a.id) }} title={a.name} onClick={() => toggle(a.id)}>
              <AccountMark platform={a.platform} small /><span>{a.handle}</span>
              <Show when={byHand(a, props.draft.media)}><Icon name="assignee" size={12} /></Show>
            </button>
          }</For>
        </div>
        <Collapse open={titled()}>
          <label class="socials-field"><span>Title</span>
            <input class="mw-input mw-box" value={props.draft.title} onInput={(e) => change({ title: e.currentTarget.value })} />
          </label>
        </Collapse>
        <textarea class="mw-input mw-box socials-text" rows={4} placeholder="What do you want to say?" aria-label="Text" value={props.draft.text}
          ref={(el) => autoGrow(el, () => props.draft.text)} onInput={(e) => change({ text: e.currentTarget.value })}
          onPaste={(e) => {
            const pasted = [...(e.clipboardData?.files ?? [])];
            if (pasted.length) { e.preventDefault(); void add(pasted); }
          }} />
        <Show when={chosen().some((a) => platformOf(a.platform)!.threads)}><p class="socials-hint">A line with only --- starts the next post of a thread.</p></Show>
        <Show when={ai() && chosen().length}>
          <button type="button" class="mw-button mw-box socials-add-file" disabled={thinking() !== null || !props.draft.text.trim()} title="Writes the text for each account in its length and tone. You can change it before it goes out." onClick={() => void adaptAll()}>
            <Show when={thinking() === "adapt"} fallback={<Icon name="ai-generate" size={16} />}><span class="mw-spinner" /></Show>Adapt to each account
          </button>
        </Show>

        <Show when={props.draft.media.length}>
          <ul class="socials-media-list">
            <For each={props.draft.media}>{(m, i) =>
              <li class="mw-fade-in">
                <MediaThumb media={m} files={files()} />
                <input class="mw-input mw-box" placeholder="Describe it for people who can't see it" aria-label={`Description of ${m.name}`} value={m.alt}
                  onChange={(e) => change({ media: props.draft.media.map((other, at) => (at === i() ? { ...other, alt: e.currentTarget.value } : other)) })} />
                <Show when={ai() && m.mime.startsWith("image/")}>
                  <button type="button" class="icon-button" title="Describe it with AI" aria-label={`Describe ${m.name} with AI`} disabled={thinking() !== null} onClick={() => void describe(m.url)}>
                    <Show when={thinking() === m.url} fallback={<Icon name="ai-generate" />}><span class="mw-spinner" /></Show>
                  </button>
                </Show>
                <Show when={files() && sourceOf(m)}>{(from) =>
                  <button type="button" class="icon-button" title={`Take the newest version from #${from().name}`} aria-label={`Take the newest version of ${m.name}`} disabled={renewing() !== null} onClick={() => void renew(m)}>
                    <Show when={renewing() === m.url} fallback={<Icon name="refresh" />}><span class="mw-spinner" /></Show>
                  </button>
                }</Show>
                <button type="button" class="icon-button" title="Earlier" aria-label="Move earlier" disabled={i() === 0} onClick={() => move(i(), -1)}><Icon name="menu-up" /></button>
                <button type="button" class="icon-button" title="Remove" aria-label={`Remove ${m.name}`} onClick={() => change({ media: props.draft.media.filter((_, at) => at !== i()) })}><Icon name="close" /></button>
              </li>
            }</For>
          </ul>
        </Show>
        <Show when={files()}>
          <div class="socials-chips"><button type="button" class="mw-button mw-box" disabled={uploading()} onClick={() => picker.click()}>
            <Show when={uploading()} fallback={<Icon name="attach" size={16} />}><span class="mw-spinner" /></Show>Add pictures or a video
          </button><SourcePicker context={props.context} disabled={uploading()} onPick={(file, from) => add([file], from)} onError={props.onError} /></div>
          <input ref={picker} type="file" hidden multiple accept="image/*,video/*" onChange={(e) => { void add([...e.currentTarget.files!]); e.currentTarget.value = ""; }} />
        </Show>

        <For each={chosen()}>{(a) => {
          const target = () => targetOf(a.id);
          const text = () => target()?.text ?? props.draft.text;
          const over = () => longestOf(a.platform, text()) > maxTextOf(a);
          const posts = () => outgoingTexts(a.platform, text()).length;
          return (
            <section class="socials-target mw-box mw-fade-in">
              <header>
                <AccountMark platform={a.platform} small /><strong>{a.handle}</strong>
                <span class="socials-count" classList={{ over: over() }}>{posts() > 1 ? `${posts()} posts, longest ` : ""}{longestOf(a.platform, text())} / {maxTextOf(a)}</span>
              </header>
              <Checkbox label="Write it differently here" checked={target()?.text != null} onChange={(on) => setTarget(a.id, { text: on ? props.draft.text : null })} />
              <Collapse open={target()?.text != null}>
                <textarea class="mw-input mw-box socials-text" rows={2} aria-label={`Text for ${a.handle}`} value={text()}
                  ref={(el) => autoGrow(el, text)} onInput={(e) => setTarget(a.id, { text: e.currentTarget.value })} />
              </Collapse>
              <Show when={privacyOf(a).length}>
                <Select label="Who can see it" placeholder="Who can see it" value={target()?.options.privacy ?? (a.platform === "youtube" ? "public" : null)}
                  options={privacyOf(a).map((value) => ({ value, label: privacyNames[value] ?? value }))} onChange={(privacy) => setTarget(a.id, { options: { privacy } })} />
              </Show>
              <Show when={target() && (props.draft.text || props.draft.media.length || target()!.text)}>
                <For each={target() ? problems(a) : []}>{(problem) => <p class="socials-problem"><Icon name="warning" size={14} />{problem}</p>}</For>
                <For each={adviceFor(props.draft.media, a)}>{(advice) => <p class="socials-hint">{advice}</p>}</For>
              </Show>
              <button type="button" class="socials-link" aria-expanded={previewing().includes(a.id)}
                onClick={() => setPreviewing(previewing().includes(a.id) ? previewing().filter((id) => id !== a.id) : [...previewing(), a.id])}>{previewing().includes(a.id) ? "Hide the preview" : "Preview"}</button>
              <Collapse open={previewing().includes(a.id)}><Preview account={a} title={props.draft.title} text={text()} media={props.draft.media} files={files()} /></Collapse>
              <Show when={byHand(a, props.draft.media)}><p class="socials-hint">By hand: MakeWork opens the site for you when it is time.</p></Show>
            </section>
          );
        }}</For>

        <div class="socials-field"><span>Campaign (optional)</span>
          <Combobox label="Campaign" value={props.draft.campaign ?? ""} suggestions={props.campaigns} placeholder="Trailer launch" onCommit={(campaign) => change({ campaign })} />
        </div>
        <Checkbox label="Post later" checked={!!props.draft.scheduledAt} onChange={(on) => change({ scheduledAt: on ? new Date(Math.ceil((Date.now() + hourMs) / hourMs) * hourMs).toISOString() : "" })} />
        <Collapse open={!!props.draft.scheduledAt}>
          <label class="socials-field"><span>When, in your time</span>
            <input class="mw-input mw-box" type="datetime-local" value={props.draft.scheduledAt ? localDateTimeInput(new Date(props.draft.scheduledAt)) : ""}
              onChange={(e) => e.currentTarget.value && change({ scheduledAt: new Date(e.currentTarget.value).toISOString() })} />
          </label>
          <Show when={props.draft.scheduledAt && Date.parse(props.draft.scheduledAt) < Date.now()}><p class="socials-problem"><Icon name="warning" size={14} />That time has passed.</p></Show>
          <Show when={props.times.length}>
            <div class="socials-chips"><span class="socials-hint">Your posts did best on:</span>
              <For each={props.times}>{(slot) => <button type="button" class="mw-button mw-box" title={`${slot.times.toFixed(1)} times the usual reactions, over ${slot.posts} posts`}
                onClick={() => change({ scheduledAt: nextIn(slot, Date.now()).toISOString() })}>{slotName(slot)}</button>}</For>
            </div>
          </Show>
          <p class="socials-hint">The computer that runs the channel's bot has to be on then.</p>
        </Collapse>
      </div>
      <footer class="socials-buttons">
        <button type="button" class="mw-button mw-box" disabled={props.busy || uploading()} onClick={props.onSave}>Save draft</button>
        <button type="button" class="mw-button mw-box primary" disabled={props.busy || uploading() || renewing() !== null || !ready()} onClick={props.onPost}
          title={asks() ? "Someone who may use the account has to approve it" : undefined}>
          {asks() ? "Ask to post" : props.draft.scheduledAt ? "Schedule" : "Post"}
        </button>
      </footer>
    </div>
  );
}
