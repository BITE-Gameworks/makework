// The panels for sound on a timeline, the same in every channel that has one: a region's level, fades, speed and
// effects, its track, and the master.
import { For, Show, type JSX } from "solid-js";
import { Icon } from "../../../theme/icons";
import { Section } from "../design/fields";
import AudioEffectStack from "./AudioEffectStack";
import type { MixMaster, MixRegion, MixTrack } from "./audioEngine";
import { trackColors } from "./colors";
import { changedAlike } from "./effectSettings";
import Slider from "./Slider";

export const toDb = (gain: number) => 20 * Math.log10(Math.max(0.0001, gain));
export const fromDb = (value: number) => (value <= -60 ? 0 : 10 ** (value / 20));

export interface PanelTrack extends MixTrack { name: string; color: string; position: number }
export interface PanelMaster extends MixMaster { id: number; bpm: number }
type Change<T> = { id: number; values: Partial<T> };
// What the panels change, as a channel's data has it. The previews show a value while it is dragged.
export interface MixStore {
  setRegions(changes: Change<MixRegion>[], label: string): Promise<unknown>;
  previewRegions(changes: Change<MixRegion>[]): void;
  setTrack(id: number, values: Partial<PanelTrack>, label: string): Promise<unknown>;
  previewTrack(id: number, values: Partial<PanelTrack>): void;
  setTracks(changes: Change<PanelTrack>[], label: string): Promise<unknown>;
  deleteTrack(id: number): Promise<unknown>;
  setTimeline(id: number, values: Partial<PanelMaster>, label: string): Promise<unknown>;
  previewTimeline(id: number, values: Partial<PanelMaster>): void;
  endPreview(): Promise<unknown>;
}
interface Common { store: MixStore; canEdit: boolean; onError(e: unknown): void }

const semitones = [-12, -5, -1, 1, 7, 12];

export function RegionSound(props: Common & {
  regions: MixRegion[];
  // Without sound of its own, only what shapes time is offered.
  silent?: boolean;
  // Buttons that shift the pitch.
  pitch?: boolean;
  fixedSpeed?: boolean;
}) {
  const first = () => props.regions[0]!;
  const disabled = () => !props.canEdit;
  const cancel = () => void props.store.endPreview();
  const each = (values: Partial<MixRegion>) => props.regions.map((r) => ({ id: r.id, values }));
  const set = (values: Partial<MixRegion>, label: string) => void props.store.setRegions(each(values), label).catch(props.onError);
  const show = (values: Partial<MixRegion>) => props.store.previewRegions(each(values));
  const withEffects = (after: MixRegion["effects"]) => {
    const before = first().effects;
    return props.regions.map((r) => ({ id: r.id, values: { effects: changedAlike(r.effects, before, after) } }));
  };
  const mostFade = () => Math.max(0.1, Math.min(...props.regions.map((r) => r.length)));
  // Speed keeps each region's part of its clip, so its length changes with it.
  let speedFrom: { id: number; rate: number; length: number }[] = [];
  const atSpeed = (rate: number) => (speedFrom.length ? speedFrom : props.regions).map((r) => ({ id: r.id, values: { rate, length: r.length * r.rate / rate } }));
  const shifted = (semi: number) => props.regions.map((r) => {
    const rate = Math.min(4, Math.max(0.25, r.rate * 2 ** (semi / 12)));
    return { id: r.id, values: { rate, length: r.length * r.rate / rate } };
  });
  return <>
    <Section title="Shape">
      <Show when={!props.silent}>
        <Slider label="Volume" value={toDb(first().gain)} min={-60} max={12} step={0.5} suffix=" dB" decimals={1} disabled={disabled()}
          onPreview={(v) => show({ gain: fromDb(v) })} onCancel={cancel} onCommit={(v) => set({ gain: fromDb(v) }, "Region volume")} />
      </Show>
      <Slider label="Fade in" value={first().fadeIn} min={0} max={mostFade()} step={0.01} suffix=" s" disabled={disabled()}
        onPreview={(fadeIn) => show({ fadeIn })} onCancel={cancel} onCommit={(fadeIn) => set({ fadeIn }, "Fade in")} />
      <Slider label="Fade out" value={first().fadeOut} min={0} max={mostFade()} step={0.01} suffix=" s" disabled={disabled()}
        onPreview={(fadeOut) => show({ fadeOut })} onCancel={cancel} onCommit={(fadeOut) => set({ fadeOut }, "Fade out")} />
      <Show when={!props.fixedSpeed}>
        <Slider label="Speed" title="Playback speed; pitch follows" value={first().rate} min={0.25} max={4} step={0.01} curved suffix="x" disabled={disabled()}
          onPreview={(rate) => {
            if (!speedFrom.length) speedFrom = props.regions.map((r) => ({ id: r.id, rate: r.rate, length: r.length }));
            props.store.previewRegions(atSpeed(rate));
          }}
          onCancel={() => { speedFrom = []; cancel(); }}
          onCommit={(rate) => {
            const changes = atSpeed(rate);
            speedFrom = [];
            void props.store.setRegions(changes, "Speed").catch(props.onError);
          }} />
      </Show>
      <Show when={props.pitch}>
        <div class="media-buttons">
          <For each={semitones}>{(semi) =>
            <button class="mw-button mw-box" disabled={disabled()} title={`Shift pitch ${semi > 0 ? "up" : "down"} ${Math.abs(semi)} semitones (changes speed)`}
              onClick={() => void props.store.setRegions(shifted(semi), "Pitch").catch(props.onError)}>{semi > 0 ? "+" : ""}{semi}</button>
          }</For>
        </div>
      </Show>
    </Section>
    <Show when={!props.silent}>
      <Section title="Sound effects">
        <AudioEffectStack effects={first().effects} disabled={disabled()} onChange={(effects, label) => void props.store.setRegions(withEffects(effects), label).catch(props.onError)}
          onPreview={(effects) => props.store.previewRegions(withEffects(effects))} onCancel={cancel} />
      </Section>
    </Show>
  </>;
}

export function TrackPanel(props: Common & {
  track: PanelTrack | null; tracks: PanelTrack[];
  // Beside delete, such as a download.
  children?: JSX.Element;
}) {
  return (
    <Show when={props.track} keyed fallback={<p class="media-hint">Select a track by clicking its header or lane.</p>}>{(t) => {
      const set = (values: Partial<PanelTrack>, label: string) => void props.store.setTrack(t.id, values, label).catch(props.onError);
      const show = (values: Partial<PanelTrack>) => props.store.previewTrack(t.id, values);
      const cancel = () => void props.store.endPreview();
      const index = () => props.tracks.findIndex((x) => x.id === t.id);
      const swap = (by: number) => {
        const other = props.tracks[index() + by];
        if (!other) return;
        void props.store.setTracks([{ id: t.id, values: { position: other.position } }, { id: other.id, values: { position: t.position } }], "Move track").catch(props.onError);
      };
      return <>
        <Section title="Track">
          <input class="mw-input mw-box media-wide" value={t.name} aria-label="Track name" disabled={!props.canEdit}
            onChange={(e) => e.currentTarget.value.trim() && set({ name: e.currentTarget.value.trim() }, "Rename track")} />
          <div class="media-colors">
            <For each={trackColors}>{(c) =>
              <button class="media-color mw-box" classList={{ on: t.color === c }} style={{ background: c }} aria-label={c} disabled={!props.canEdit} onClick={() => set({ color: c }, "Track color")} />
            }</For>
          </div>
          <Slider label="Volume" value={toDb(t.gain)} min={-60} max={6} step={0.5} suffix=" dB" decimals={1} disabled={!props.canEdit}
            onPreview={(v) => show({ gain: fromDb(v) })} onCancel={cancel} onCommit={(v) => set({ gain: fromDb(v) }, "Track volume")} />
          <Slider label="Pan" value={t.pan} min={-1} max={1} step={0.01} scale={100} decimals={0} disabled={!props.canEdit}
            onPreview={(pan) => show({ pan })} onCancel={cancel} onCommit={(pan) => set({ pan }, "Pan")} />
          <div class="media-buttons">
            <button class="mw-button mw-box" aria-pressed={t.mute} classList={{ on: t.mute }} disabled={!props.canEdit} onClick={() => set({ mute: !t.mute }, "Mute")}>Mute</button>
            <button class="mw-button mw-box" aria-pressed={t.solo} classList={{ on: t.solo }} disabled={!props.canEdit} onClick={() => set({ solo: !t.solo }, "Solo")}>Solo</button>
            <button class="mw-button mw-box" aria-pressed={t.mono} classList={{ on: t.mono }} disabled={!props.canEdit} title="Mix the track's channels down to one, then pan it"
              onClick={() => set({ mono: !t.mono }, t.mono ? "Stereo track" : "Mono track")}>Mono</button>
            <button class="icon-button" title="Move up" aria-label="Move track up" disabled={!props.canEdit || index() <= 0} onClick={() => swap(-1)}><Icon name="sort-up" /></button>
            <button class="icon-button" title="Move down" aria-label="Move track down" disabled={!props.canEdit || index() >= props.tracks.length - 1} onClick={() => swap(1)}><Icon name="sort-down" /></button>
          </div>
        </Section>
        <Section title="Track effects">
          <AudioEffectStack effects={t.effects} disabled={!props.canEdit} live onChange={(effects, label) => set({ effects }, label)}
            onPreview={(effects) => show({ effects })} onCancel={cancel} />
        </Section>
        {props.children}
        <button class="mw-button mw-box media-wide danger" disabled={!props.canEdit} onClick={() => void props.store.deleteTrack(t.id).catch(props.onError)}><Icon name="delete" size={14} />Delete track</button>
      </>;
    }}</Show>
  );
}

export function MasterPanel(props: Common & { timeline: PanelMaster }) {
  const set = (values: Partial<PanelMaster>, label: string) => void props.store.setTimeline(props.timeline.id, values, label).catch(props.onError);
  const show = (values: Partial<PanelMaster>) => props.store.previewTimeline(props.timeline.id, values);
  const cancel = () => void props.store.endPreview();
  return <>
    <Section title="Master">
      <Slider label="Volume" value={toDb(props.timeline.gain)} min={-60} max={12} step={0.5} suffix=" dB" decimals={1} disabled={!props.canEdit}
        onPreview={(v) => show({ gain: fromDb(v) })} onCancel={cancel} onCommit={(v) => set({ gain: fromDb(v) }, "Master volume")} />
      <Slider label="Tempo" value={props.timeline.bpm} min={20} max={300} step={1} decimals={0} suffix=" bpm" disabled={!props.canEdit}
        onPreview={(bpm) => show({ bpm })} onCancel={cancel} onCommit={(bpm) => set({ bpm }, "Tempo")} />
    </Section>
    <Section title="Master effects">
      <AudioEffectStack effects={props.timeline.effects} disabled={!props.canEdit} live onChange={(effects, label) => set({ effects }, label)}
        onPreview={(effects) => show({ effects })} onCancel={cancel} />
    </Section>
  </>;
}
