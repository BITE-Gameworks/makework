import { Show, createResource } from "solid-js";
import { linkPreview } from "./linkPreview";

// A card under a message for a page it links to: site, title, description and picture, read through the desktop app.
export function LinkPreviewView(props: { url: string }) {
  const [preview] = createResource(() => props.url, linkPreview);
  return (
    <Show when={preview()}>
      {(p) => (
        <a class="chat-link-preview mw-box mw-fade-in" href={p().url} target="_blank" rel="noopener noreferrer" title={p().url}>
          <span class="chat-link-preview-site">{p().site}</span>
          <span class="chat-link-preview-title">{p().title}</span>
          <Show when={p().description}><span class="chat-link-preview-text">{p().description}</span></Show>
          <Show when={p().image}>{(src) => <img class="chat-link-preview-image" src={src()} alt="" loading="lazy" />}</Show>
        </a>
      )}
    </Show>
  );
}
