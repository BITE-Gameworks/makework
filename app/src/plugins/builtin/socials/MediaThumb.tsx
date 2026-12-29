import { Show } from "solid-js";
import { Icon } from "../../../theme/icons";
import type { ChannelFiles } from "../../types";

export function MediaThumb(props: { media: { url: string; thumb: string; mime: string; name: string; alt: string }; files?: ChannelFiles }) {
  const image = () => (props.media.mime.startsWith("image/") ? props.files?.src(props.media.url) ?? (props.media.thumb || null) : props.media.thumb || null);
  return (
    <span class="socials-thumb mw-box" title={props.media.name}>
      <Show when={image()} fallback={<Icon name={props.media.mime.startsWith("video/") ? "channel-video" : "file"} size={24} />}>{(src) => <img src={src()} alt={props.media.alt} />}</Show>
    </span>
  );
}
