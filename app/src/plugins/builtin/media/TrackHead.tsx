import { Show, createSignal, type JSX } from "solid-js";
import { Icon } from "../../../theme/icons";
import type { MixTrack } from "./audioEngine";

export interface HeadTrack extends MixTrack { name: string; color: string }

// A track's name, mute, solo, mono, volume and pan beside its lane. `onPreview` shows a value while it is dragged.
export default function TrackHead(props: {
  track: HeadTrack; level: number; active: boolean; canEdit: boolean;
  // More buttons beside mute and solo.
  children?: JSX.Element;
  onSelect(): void; onChange(values: Partial<HeadTrack>, label: string): void; onPreview(values: Partial<HeadTrack>): void;
}) {
  const t = () => props.track;
  const [renaming, setRenaming] = createSignal(false);
  return (
    <div class="media-track-head" classList={{ active: props.active }} style={{ "--color": t().color }} onPointerDown={props.onSelect}>
        <span class="media-track-color" title="Track level" style={{ background: "linear-gradient(to top, " + (props.level >= 1 ? "var(--mw-danger)" : "var(--mw-accent)") + " " + Math.min(100, props.level * 100) + "%, var(--color) 0)" }} />
        <Show when={renaming()} fallback={<strong class="media-track-name" onDblClick={() => props.canEdit && setRenaming(true)} title="Double-click to rename">{t().name}</strong>}>
          <input class="code-rename" value={t().name} aria-label="Track name" ref={(el) => requestAnimationFrame(() => el.select())}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setRenaming(false); }}
            onBlur={(e) => { setRenaming(false); if (e.currentTarget.value.trim() && e.currentTarget.value !== t().name) props.onChange({ name: e.currentTarget.value.trim() }, "Rename track"); }} />
        </Show>
        <div class="media-track-buttons">
          <button class="media-toggle" classList={{ on: t().mute }} aria-pressed={t().mute} title={t().mute ? "Unmute" : "Mute"} disabled={!props.canEdit} onClick={() => props.onChange({ mute: !t().mute }, "Mute")}>M</button>
          <button class="media-toggle wide" classList={{ on: t().mono }} aria-pressed={t().mono} title={t().mono ? "Mono: channels mixed into one. Click for stereo." : "Stereo. Click to mix down to mono."}
            disabled={!props.canEdit} onClick={() => props.onChange({ mono: !t().mono }, t().mono ? "Stereo track" : "Mono track")}>{t().mono ? "Mono" : "Stereo"}</button>
          <button class="media-toggle solo" classList={{ on: t().solo }} aria-pressed={t().solo} title={t().solo ? "Turn off solo" : "Solo"} disabled={!props.canEdit} onClick={() => props.onChange({ solo: !t().solo }, "Solo")}>S</button>
          {props.children}
          <Show when={t().effects.some((e) => e.on)}><span class="media-fx-badge" title={t().effects.filter((e) => e.on).map((e) => e.type).join(", ")}>FX</span></Show>
        </div>
        <label class="media-mini" title="Track volume">
          <Icon name="volume" size={13} />
          <input type="range" min="0" max="2" step="0.01" value={t().gain} disabled={!props.canEdit} aria-label="Track volume"
            onInput={(e) => props.onPreview({ gain: e.currentTarget.valueAsNumber })}
            onChange={(e) => props.onChange({ gain: e.currentTarget.valueAsNumber }, "Track volume")} />
        </label>
        <label class="media-mini" title="Pan">
          <small>L</small>
          <input type="range" min="-1" max="1" step="0.02" value={t().pan} disabled={!props.canEdit} aria-label="Pan"
            onInput={(e) => props.onPreview({ pan: e.currentTarget.valueAsNumber })}
            onChange={(e) => props.onChange({ pan: e.currentTarget.valueAsNumber }, "Pan")} onDblClick={() => props.onChange({ pan: 0 }, "Pan")} />
          <small>R</small>
        </label>
    </div>
  );
}
