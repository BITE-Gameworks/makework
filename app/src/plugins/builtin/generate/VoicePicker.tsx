// The saved voices an audio model speaks in (docs/ai.md, Voices): picking one, and adding one from an RVC file or a clip,
// with its license and a word on whose voice it is.
import { Show, createEffect, createResource, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { AudioModelInfo } from "../../../core/audioGen";
import { leastClipSeconds, mostClipSeconds, type SavedVoice } from "../../../core/savedVoice";
import { Checkbox } from "../../../ui/Checkbox";
import ConfirmPrompt from "../../../ui/ConfirmPrompt";
import Select from "../../../ui/Select";
import type { ChannelAi } from "../../types";
import { decode, resample } from "../media/audioEngine";
import type { PickedSound } from "../media/pickedSound";
import { encodeWav } from "../media/wav";
import { FileButton } from "./FileButton";

const clipRate = 24000;
const otherLicense = "other";
const licenses = ["CC0 (public domain)", "CC BY 4.0", "CC BY-NC 4.0 (not for commercial use)", "My own voice", "Used with the speaker's permission", "Generated, not a real person"];
export const voiceWarning = "Only add voices you have permission to use. Don't use a voice to impersonate, deceive or harass anyone. Many shared voices copy real "
  + "actors or characters from games and films: a license from whoever made the file doesn't cover the voice itself.";

// A clip to make a voice of.
export type ClipSource = Pick<PickedSound, "name" | "seconds" | "render"> & { license?: string; source?: string };

interface Draft { name: string; author: string; license: string; ownLicense: string; source: string; allowed: boolean }
const empty: Draft = { name: "", author: "", license: "", ownLicense: "", source: "", allowed: false };
const stem = (name: string) => name.replace(/\.[^.]+$/, "");

export const licenseText = (voice: Pick<SavedVoice, "license">) => voice.license || "License not stated: ask before publishing anything made with it";

export function VoicePicker(props: {
  ai: NonNullable<ChannelAi["audio"]>; model: AudioModelInfo; value: string; onPick(voice: SavedVoice | null): void;
  // A generated sound to save as a voice, and that it was taken.
  clip: ClipSource | null; onClipDone(): void;
  picked(): PickedSound | null; fail(e: unknown): void;
}) {
  const kind = () => props.model.audio.savedVoice!;
  const [voices, { refetch }] = createResource(() => props.ai.voices().catch((e): SavedVoice[] => {
    props.fail(e);
    return [];
  }));
  const fitting = () => (voices() ?? []).filter((v) => v.kind === kind());
  const chosen = () => fitting().find((v) => v.id === props.value) ?? fitting()[0] ?? null;
  createEffect(() => { if (voices()) props.onPick(chosen()); });

  const [draft, setDraft] = createStore<Draft>({ ...empty });
  const [file, setFile] = createSignal<File | null>(null);
  const [index, setIndex] = createSignal<File | null>(null);
  const [clip, setClip] = createSignal<ClipSource | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [removing, setRemoving] = createSignal(false);
  const open = () => (kind() === "rvc" ? !!file() : !!clip());
  const close = () => {
    setFile(null);
    setIndex(null);
    setClip(null);
    setDraft({ ...empty });
  };
  const startClip = (next: ClipSource) => {
    if (next.seconds < leastClipSeconds) return props.fail(new Error(`Pick at least ${leastClipSeconds} seconds of the voice. 10 or more work better.`));
    setDraft({ ...empty, name: stem(next.name), license: next.license ?? "", source: next.source ?? "" });
    setClip(next);
  };
  createEffect(() => {
    if (!props.clip || kind() !== "clip") return;
    startClip(props.clip);
    props.onClipDone();
  });
  const clipFile = async (picked: File) => {
    const buffer = await decode(picked);
    startClip({ name: picked.name, seconds: buffer.duration, render: (rate) => resample(buffer, rate) });
  };
  const useSelection = () => {
    const picked = props.picked();
    if (picked) startClip(picked);
    else props.fail(new Error("Select a region with the voice on the timeline first, or a range on its ruler."));
  };
  const license = () => (draft.license === otherLicense ? draft.ownLicense.trim() : draft.license);
  const missing = () => (!draft.name.trim() ? "Name the voice." : !draft.license || (draft.license === otherLicense && !license()) ? "Say what its license is."
    : !draft.allowed ? "Confirm that you may use this voice." : null);

  // The clip's first part, one channel, as long as a model listens to.
  const voiceClip = async (from: ClipSource) => {
    const sound = await from.render(clipRate);
    const all = Array.from({ length: sound.numberOfChannels }, (_, c) => sound.getChannelData(c));
    const length = Math.min(sound.length, mostClipSeconds * clipRate);
    const mono = new Float32Array(length).map((_, i) => all.reduce((sum, channel) => sum + channel[i]!, 0) / all.length);
    return encodeWav({ sampleRate: clipRate, numberOfChannels: 1, length, getChannelData: () => mono });
  };
  const add = async () => {
    setSaving(true);
    try {
      const data = kind() === "rvc" ? file()! : await voiceClip(clip()!);
      const voice = await props.ai.addVoice(props.model.id, {
        name: draft.name.trim(), kind: kind(), author: draft.author.trim(), license: draft.license === "unknown" ? "" : license(), source: draft.source.trim(), file: data, index: index() ?? undefined,
      });
      close();
      await refetch();
      props.onPick(voice);
    } catch (e) {
      props.fail(e);
    } finally {
      setSaving(false);
    }
  };
  const remove = async (voice: SavedVoice) => {
    setRemoving(false);
    try {
      await props.ai.removeVoice(voice.id);
      await refetch();
    } catch (e) {
      props.fail(e);
    }
  };

  return (
    <>
      <Show when={chosen()} fallback={
        <p class="paint-hint">{voices.loading ? "Looking for voices..." : kind() === "rvc" ? "No voices yet: add an RVC voice file (.pth)." : "No voices yet: make one from a clip of a voice, such as speech you generated."}</p>
      }>
        {(voice) => <>
          <Select label="Voice" value={voice().id} options={fitting().map((v) => ({ value: v.id, label: v.name, detail: v.license || "License not stated" }))}
            onChange={(id) => props.onPick(fitting().find((v) => v.id === id) ?? null)} />
          <p class="paint-hint">{[voice().author && `By ${voice().author}`, licenseText(voice()), voice().source].filter(Boolean).join(". ")}</p>
        </>}
      </Show>
      <div class="paint-prompt-buttons">
        <Show when={kind() === "rvc"} fallback={<>
          <button class="mw-button mw-box" title="Make a voice from the selected region, else the selected range" onClick={useSelection}>New from selection</button>
          <FileButton accept="audio/*" label="Make a voice from a sound file" onFile={(picked) => void clipFile(picked).catch(props.fail)} />
        </>}>
          <FileButton accept=".pth" label="Add an RVC voice (.pth)" text="Add a voice" onFile={(picked) => {
            setDraft({ ...empty, name: stem(picked.name) });
            setFile(picked);
          }} />
        </Show>
        <Show when={chosen()}>
          <button class="mw-button mw-box" onClick={() => setRemoving(true)}>Remove</button>
        </Show>
      </div>
      <ConfirmPrompt open={removing()} confirmLabel="Remove" onCancel={() => setRemoving(false)} question={`Remove the voice ${chosen()?.name ?? ""} from the AI Node?`}
        onConfirm={() => void remove(chosen()!)} />
      <Show when={open()}>
        <div class="paint-audio-take mw-box" role="group" aria-label="New voice">
          <input class="mw-input mw-box" aria-label="Voice name" placeholder="Name" value={draft.name} onInput={(e) => setDraft("name", e.currentTarget.value)} />
          <Show when={kind() === "rvc"}>
            <div class="paint-generate-lora mw-box">
              <span class="paint-generate-lora-name" title={index()?.name}>{index()?.name ?? "Index file (optional, closer to the voice)"}</span>
              <FileButton accept=".index" label="Pick the voice's .index file" on={!!index()} onFile={setIndex} />
            </div>
          </Show>
          <Show when={(clip()?.seconds ?? 0) > mostClipSeconds}><p class="paint-hint">The first {mostClipSeconds} seconds are used.</p></Show>
          <Select label="License" value={draft.license} onChange={(value) => setDraft("license", value)} options={[
            { value: "", label: "Pick its license" }, ...licenses.map((value) => ({ value, label: value })), { value: "unknown", label: "Not stated" }, { value: otherLicense, label: "Another license" },
          ]} />
          <Show when={draft.license === otherLicense}>
            <input class="mw-input mw-box" aria-label="Its license" placeholder="Its license, or a link to it" value={draft.ownLicense} onInput={(e) => setDraft("ownLicense", e.currentTarget.value)} />
          </Show>
          <input class="mw-input mw-box" aria-label="Who made it" placeholder="Made by (optional)" value={draft.author} onInput={(e) => setDraft("author", e.currentTarget.value)} />
          <input class="mw-input mw-box" aria-label="Where it is from" placeholder="Where it is from, such as a link (optional)" value={draft.source} onInput={(e) => setDraft("source", e.currentTarget.value)} />
          <p class="warning">{voiceWarning}</p>
          <Checkbox label="I have permission to use this voice, and won't use it to impersonate anyone" checked={draft.allowed} onChange={(on) => setDraft("allowed", on)} />
          <div class="paint-prompt-buttons">
            <button class="mw-button primary mw-box" disabled={!!missing() || saving()} title={missing() ?? "Keep it on the AI Node"} onClick={() => void add()}>
              <Show when={saving()}><span class="mw-spinner" /></Show>{saving() ? "Adding" : "Add voice"}
            </button>
            <button class="mw-button mw-box" disabled={saving()} onClick={close}>Cancel</button>
          </div>
        </div>
      </Show>
    </>
  );
}
