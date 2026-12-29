import { For, Show } from "solid-js";
import type { ChannelFiles } from "../../types";
import AccountMark from "./AccountMark";
import { MediaThumb } from "./MediaThumb";
import type { DraftMedia } from "./data";
import { outgoingTexts, type Account } from "./model";
import { platformOf } from "./platforms/list";

const parts = /(https?:\/\/[^\s]+|[#@][\p{L}\p{N}_.]+)/u;

// About how a post looks on a platform: where its text folds, how pictures are cropped, how a thread splits.
export default function Preview(props: { account: Account; title: string; text: string; media: DraftMedia[]; files?: ChannelFiles }) {
  const platform = () => platformOf(props.account.platform)!;
  return (
    <div class="socials-preview mw-fade-in">
      <For each={outgoingTexts(platform().id, props.text)}>{(text, i) => {
        const fold = () => (platform().fold && text.length > platform().fold! ? platform().fold! : null);
        return (
          <article class="mw-box">
            <header><AccountMark platform={props.account.platform} small /><strong>{props.account.name || props.account.handle}</strong><span class="socials-hint">{props.account.handle}</span></header>
            <Show when={platform().title && props.title && i() === 0}><h4>{props.title}</h4></Show>
            <p class="socials-post-text"><For each={text.slice(0, fold() ?? text.length).split(parts)}>{(piece, at) => (at() % 2 ? <span class="socials-linked">{piece}</span> : piece)}</For>
              <Show when={fold()}><span class="socials-hint">... more</span></Show></p>
            <Show when={i() === 0 && props.media.length}>
              <div class="socials-preview-media" style={{ "--crop": platform().crop ?? "auto", "--count": Math.min(2, props.media.length) }}>
                <For each={props.media.slice(0, 4)}>{(m) => <MediaThumb media={m} files={props.files} />}</For>
              </div>
            </Show>
          </article>
        );
      }}</For>
      <p class="socials-hint">About how it looks. The site may show it a little differently.</p>
    </div>
  );
}
