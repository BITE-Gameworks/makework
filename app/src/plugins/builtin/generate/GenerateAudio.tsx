// Music, sound effects and speech from an audio model, and changes to a sound (docs/ai.md, Audio models), while audio
// AI is on: in a new style, with a part made anew, carried on, with another instrument, or split into stems.
import { For, Show, createEffect, createResource, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { audioActions, audioLayers, shortestRedo, type AudioAction, type AudioKind } from "../../../core/audioSpec";
import type { SavedVoice, VoiceKind } from "../../../core/savedVoice";
import { readJson, writeJson } from "../../../core/storage";
import { Icon } from "../../../theme/icons";
import { autoGrow } from "../../../ui/autoGrow";
import { saveBlob } from "../../../ui/saveBlob";
import Select from "../../../ui/Select";
import type { ChannelContext } from "../../types";
import { NumberField, Section } from "../design/fields";
import { decode, resample } from "../media/audioEngine";
import type { PickedSound } from "../media/pickedSound";
import Slider from "../media/Slider";
import { encodeWav } from "../media/wav";
import { audioTakes, dropAudioTake, makeAudioTake, makingAudio, takeFile, type AudioTake } from "./audioTakes";
import { createElapsed } from "./createElapsed";
import { FileButton } from "./FileButton";
import { earlierAudioPrompts, savedAudioPrompts } from "./promptHistory";
import { PromptLists } from "./PromptTools";
import { stageText } from "./sampling";
import { VoicePicker, type ClipSource } from "./VoicePicker";

type Task = "music" | "effect" | "speech" | "read" | Exclude<AudioAction, "make">;
const tasks: { value: Task; label: string; kind: AudioKind; action: AudioAction; run: string }[] = [
  { value: "music", label: "Music", kind: "music", action: "make", run: "Generate" },
  { value: "effect", label: "Sound effect", kind: "effect", action: "make", run: "Generate" },
  { value: "speech", label: "Speech", kind: "speech", action: "make", run: "Speak" },
  { value: "revoice", label: "A recording in another voice", kind: "voice", action: "revoice", run: "Change the voice" },
  { value: "read", label: "Speech in a saved voice", kind: "voice", action: "make", run: "Speak" },
  { value: "restyle", label: "A sound in a new style", kind: "music", action: "restyle", run: "Restyle" },
  { value: "redo", label: "A part made anew", kind: "music", action: "redo", run: "Make anew" },
  { value: "extend", label: "Carry on a sound", kind: "music", action: "extend", run: "Carry on" },
  { value: "layer", label: "Add an instrument", kind: "music", action: "layer", run: "Add" },
  { value: "split", label: "Split into stems", kind: "split", action: "split", run: "Split" },
];

interface Settings {
  task: Task;
  // The model picked for each task, and what was written for each kind.
  models: Partial<Record<Task, string>>;
  prompts: Partial<Record<AudioKind, string>>;
  // 0: the model's own.
  seconds: Partial<Record<AudioKind, number>>;
  more: number;
  negative: string; lyrics: string; key: string; bpm: number | null; steps: number; seed: number | null;
  voice: string; direction: string; language: string; savedVoices: Partial<Record<VoiceKind, string>>; pitch: number; keep: number; layer: string;
}
const storageKey = "generate.audio";
const defaults: Settings = {
  task: "music", models: {}, prompts: {}, seconds: {}, more: 20, negative: "", lyrics: "", key: "", bpm: null, steps: 0, seed: null,
  voice: "", direction: "", language: "", savedVoices: {}, pitch: 0, keep: 0.8, layer: "drums",
};
const [settings, setSettings] = createStore<Settings>({ ...defaults, ...readJson<Partial<Settings>>(storageKey, {}) });
let saveTimer: ReturnType<typeof setTimeout> | undefined;
const save = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeJson(storageKey, JSON.parse(JSON.stringify(settings))), 400);
};
const set = <K extends keyof Settings>(key: K, value: Settings[K]) => {
  setSettings(key, value);
  save();
};
const setIn = <K extends "models" | "prompts" | "seconds">(key: K, of: keyof Settings[K], value: Settings[K][keyof Settings[K]]) =>
  set(key, { ...settings[key], [of]: value });

const mostAdded = 120;
const languageNames = new Intl.DisplayNames(undefined, { type: "language" });
const spokenName = (voice: string) => voice.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
const lengthText = (seconds: number) => `${seconds.toFixed(1)} s`;

// What the project the sounds are for gives and takes.
export interface AudioProject {
  // What is picked in it, to change; null when nothing with sound is.
  picked(): PickedSound | null;
  bpm(): number;
  // Puts a take in the library, and on the timeline too when `place`: where the sound it was made from starts, else at
  // the cursor, with a track for each file.
  add(take: AudioTake, place: boolean): Promise<void>;
}

type Source = Omit<PickedSound, "at"> & { at?: number };

export function GenerateAudioSection(props: { ctx: ChannelContext; project: AudioProject; canEdit: boolean; shown: boolean; fail(e: unknown): void }) {
  const ai = () => props.ctx.ai!;
  // Asked for once the tab is opened.
  const [opened, setOpened] = createSignal(false);
  createEffect(() => props.shown && setOpened(true));
  const [models, { refetch }] = createResource(opened, () => ai().audio!.models().catch((e) => {
    props.fail(e);
    return [];
  }));
  const modelsFor = (t: (typeof tasks)[number]) => (models() ?? []).filter((m) => m.audio.kind === t.kind && audioActions(m.audio).includes(t.action));
  const offered = () => tasks.filter((t) => modelsFor(t).length);
  const task = () => offered().find((t) => t.value === settings.task) ?? offered()[0];
  const chosen = () => {
    const now = task();
    const list = now ? modelsFor(now) : [];
    return list.find((m) => m.id === settings.models[now!.value]) ?? list[0];
  };
  const spec = () => chosen()?.audio;
  const kind = (): AudioKind => task()?.kind ?? "music";
  const action = (): AudioAction => task()?.action ?? "make";
  const prompt = () => settings.prompts[kind()] ?? "";
  const setPrompt = (text: string) => setIn("prompts", kind(), text);
  const making = () => action() === "make";
  // Speech, by a speech model or in a saved voice.
  const speaking = () => kind() === "speech" || (kind() === "voice" && making());
  const wordless = () => action() === "split" || action() === "revoice";
  const [voice, setVoice] = createSignal<SavedVoice | null>(null);
  const [voiceClip, setVoiceClip] = createSignal<ClipSource | null>(null);
  const savedVoice = () => { const now = voice(); return now && now.kind === spec()?.savedVoice ? now : null; };
  const seconds = () => Math.min(spec()?.mostSeconds || Infinity, settings.seconds[kind()] || (spec()?.seconds ?? 5));

  const [source, setSourceNow] = createSignal<Source | null>(null);
  const [part, setPart] = createSignal<{ from: number; to: number }>({ from: 0, to: 0 });
  const setSource = (next: Source | null) => {
    setSourceNow(next);
    setPart(next?.part ?? { from: 0, to: Math.min(10, next?.seconds ?? 0) });
  };
  const fromBlob = async (blob: Blob, name: string, at?: number) => {
    const buffer = await decode(blob);
    setSource({ name, seconds: buffer.duration, at, render: (rate) => resample(buffer, rate) });
  };
  const pickNow = () => {
    const picked = props.project.picked();
    if (picked) setSource(picked);
    else props.fail(new Error("Select a region with sound on the timeline first, or a range on its ruler."));
  };

  const missing = () => {
    const from = source();
    if (!making() && !from) return "Pick the sound to change.";
    if (from && !making()) {
      const longest = spec()?.mostSeconds ?? 0;
      if (from.seconds + (action() === "extend" ? settings.more : 0) > longest) return `This model works on at most ${longest} seconds.`;
      if (action() === "redo" && part().to - part().from < shortestRedo) return "Pick at least a second to make anew.";
    }
    if (spec()?.savedVoice && !savedVoice()) return "Add a voice first.";
    if (!wordless() && !prompt().trim()) return speaking() ? "Write what is said." : "Write what it sounds like.";
    return spec()?.describesVoice && !settings.direction.trim() ? "Describe the voice." : null;
  };

  const generate = async () => {
    const current = makingAudio();
    if (current) return current.stop.abort();
    const model = chosen();
    if (!model) return;
    if (missing()) return props.fail(new Error(missing()!));
    const { audio } = model;
    const from = making() ? null : source()!;
    const said = audio.savedVoice ? savedVoice()! : undefined;
    const text = wordless() ? "" : prompt().trim();
    if (text) earlierAudioPrompts.add({ prompt: text, negative: audio.negatives ? settings.negative.trim() : "", model: model.id });
    const lyrics = audio.lyrics ? settings.lyrics.trim() : "";
    try {
      await makeAudioTake(ai().audio!, model, {
        model: model.id, action: action(), prompt: text,
        negativePrompt: (audio.negatives && settings.negative.trim()) || undefined, lyrics: lyrics || undefined,
        seconds: action() === "extend" ? settings.more : making() && !speaking() ? seconds() : undefined,
        seed: settings.seed ?? undefined, steps: audio.fixedSteps ? undefined : settings.steps || undefined,
        bpm: (audio.meter && settings.bpm) || undefined, key: (audio.meter && settings.key.trim()) || undefined,
        voice: audio.voices ? (audio.voices.includes(settings.voice) ? settings.voice : audio.voices[0]) : undefined,
        direction: (kind() === "speech" && settings.direction.trim()) || undefined,
        language: ((speaking() || lyrics) && settings.language) || undefined,
        audio: from ? encodeWav(await from.render(audio.rate)) : undefined,
        ...(action() === "redo" ? part() : {}),
        keep: action() === "restyle" ? settings.keep : undefined, layer: action() === "layer" ? settings.layer : undefined,
        savedVoice: said?.id, pitch: said?.kind === "rvc" ? settings.pitch : undefined,
      }, from ? { name: from.name, at: from.at } : undefined, said);
    } catch (e) {
      props.fail(e);
    }
  };
  const runOnEnter = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || makingAudio()) return;
    e.preventDefault();
    void generate();
  };

  const [adding, setAdding] = createSignal<string | null>(null);
  const add = async (take: AudioTake, place: boolean) => {
    setAdding(take.id);
    try {
      await props.project.add(take, place);
    } catch (e) {
      props.fail(e);
    } finally {
      setAdding(null);
    }
  };
  // Its own sound as the one to change next, with a way to change it picked when none is.
  const change = async (take: AudioTake) => {
    try {
      await fromBlob(take.files[0]!.blob, take.name, take.from?.at);
      const edits = offered().filter((t) => t.action !== "make");
      if (!edits.length) throw new Error("No model that changes a sound is on your AI Nodes yet.");
      if (making()) set("task", edits[0]!.value);
    } catch (e) {
      props.fail(e);
    }
  };
  // Its sound as a voice, for the model that follows a clip.
  const keepsClips = () => offered().find((t) => t.kind === "voice" && modelsFor(t).some((m) => m.audio.savedVoice === "clip"));
  const saveVoice = async (take: AudioTake) => {
    try {
      const task = keepsClips()!;
      const buffer = await decode(take.files[0]!.blob);
      set("task", task.value);
      setIn("models", task.value, modelsFor(task).find((m) => m.audio.savedVoice === "clip")!.id);
      setVoiceClip({ name: take.name, seconds: buffer.duration, render: (rate) => resample(buffer, rate), license: "Generated, not a real person", source: `Made with ${take.model}` });
    } catch (e) {
      props.fail(e);
    }
  };
  const elapsed = createElapsed(() => makingAudio()?.since, () => props.shown);

  return (
    <Section title="Generate sound" actions={
      <button class="icon-button" title="Look for audio models again" aria-label="Look for audio models again" onClick={() => void refetch()}><Icon name="refresh" size={14} /></button>
    }>
      <div class="paint-generate">
        <Show when={chosen()} fallback={
          <p class="paint-hint">{models.loading ? "Looking for audio models..." : "No audio models yet: install audio.cpp and download one on an AI Node (Settings, AI)."}</p>
        }>
          {(model) => <>
            <Select<Task> label="What to make" value={task()!.value} options={offered().map(({ value, label }) => ({ value, label }))} onChange={(next) => set("task", next)} />
            <Select label="Audio model" value={model().id} options={modelsFor(task()!).map((m) => ({ value: m.id, label: m.name, detail: m.sources?.join(", ") }))}
              onChange={(id) => setIn("models", task()!.value, id)} />
            <Show when={model().audio.note}><p class="paint-hint">{model().audio.note}</p></Show>
            <Show when={!making()}>
              <div class="paint-generate-lora mw-box">
                <span class="paint-generate-lora-name" title={source()?.name}>{source() ? `${source()!.name}, ${lengthText(source()!.seconds)}` : "Sound to change"}</span>
                <button class="mw-button mw-box" title="The selected region, else the selected range" onClick={pickNow}>Selection</button>
                <FileButton accept="audio/*" label="Pick a sound file" onFile={(file) => void fromBlob(file, file.name).catch(props.fail)} />
              </div>
            </Show>
            <Show when={model().audio.savedVoice} keyed>
              {(saved) => <VoicePicker ai={ai().audio!} model={model()} value={settings.savedVoices[saved] ?? ""} clip={voiceClip()} onClipDone={() => setVoiceClip(null)}
                picked={props.project.picked} fail={props.fail} onPick={(next) => {
                  setVoice(next);
                  if (next && settings.savedVoices[saved] !== next.id) set("savedVoices", { ...settings.savedVoices, [saved]: next.id });
                }} />}
            </Show>
            <Show when={model().audio.savedVoice === "rvc"}>
              <Slider label="Pitch" title="Up for a voice higher than the recording's, down for a lower one. 12 is an octave." value={settings.pitch} min={-24} max={24} step={1} decimals={0} suffix=" st"
                onPreview={(v) => set("pitch", v)} onCommit={(v) => set("pitch", v)} onCancel={() => {}} />
            </Show>
            <Show when={action() === "redo" && source()}>
              {(from) => <div class="paint-generate-numbers">
                <NumberField label="From" title="Where the part starts in the sound (seconds)" value={part().from} min={0} max={from().seconds} decimals={2} suffix=" s"
                  onCommit={(v) => setPart((p) => ({ ...p, from: v }))} />
                <NumberField label="To" title="Where the part ends in the sound (seconds)" value={part().to} min={0} max={from().seconds} decimals={2} suffix=" s"
                  onCommit={(v) => setPart((p) => ({ ...p, to: v }))} />
              </div>}
            </Show>
            <Show when={action() === "restyle"}>
              <Slider label="Keep of the tune" value={settings.keep} min={0} max={1} step={0.05} scale={100} suffix="%" decimals={0} onPreview={(v) => set("keep", v)} onCommit={(v) => set("keep", v)} onCancel={() => {}} />
            </Show>
            <Show when={action() === "layer"}>
              <Select label="Instrument to add" value={settings.layer} options={audioLayers.map((value) => ({ value, label: spokenName(value) }))} onChange={(layer) => set("layer", layer)} />
            </Show>
            <Show when={model().audio.voices}>
              {(voices) => <Select label="Voice" value={voices().includes(settings.voice) ? settings.voice : voices()[0]!} options={voices().map((value) => ({ value, label: spokenName(value) }))}
                onChange={(voice) => set("voice", voice)} />}
            </Show>
            <Show when={!wordless()}>
              <PromptLists earlier={earlierAudioPrompts} saved={savedAudioPrompts} target={{
                prompt: prompt(), negative: model().audio.negatives ? settings.negative : "", model: model().id,
                use: (text, negative) => {
                  setPrompt(text);
                  if (model().audio.negatives) set("negative", negative);
                },
              }} />
              <textarea class="mw-input mw-box" rows={3} aria-label={speaking() ? "What is said" : "Audio prompt"} value={prompt()}
                placeholder={speaking() ? "What is said" : kind() === "effect" ? "What is heard: heavy rain on a tin roof, distant thunder" : "Style, instruments and mood: slow lo-fi hip hop, warm piano"}
                ref={(el) => autoGrow(el, prompt)} onInput={(e) => setPrompt(e.currentTarget.value)} onKeyDown={runOnEnter} />
            </Show>
            <Show when={kind() === "speech"}>
              <textarea class="mw-input mw-box" rows={2} aria-label={model().audio.describesVoice ? "The voice" : "How it is said"} value={settings.direction}
                placeholder={model().audio.describesVoice ? "The voice: an old sailor, rough and slow" : "How it is said (optional): whispering, excited"}
                ref={(el) => autoGrow(el, () => settings.direction)} onInput={(e) => set("direction", e.currentTarget.value)} onKeyDown={runOnEnter} />
            </Show>
            <Show when={model().audio.lyrics}>
              <textarea class="mw-input mw-box" rows={3} aria-label="Lyrics" value={settings.lyrics} placeholder={"Lyrics (empty: instrumental)\n[verse]\n[chorus]"}
                ref={(el) => autoGrow(el, () => settings.lyrics)} onInput={(e) => set("lyrics", e.currentTarget.value)} onKeyDown={runOnEnter} />
            </Show>
            <Show when={model().audio.negatives}>
              <textarea class="mw-input mw-box" rows={1} aria-label="Negative audio prompt" value={settings.negative} placeholder="What to leave out (optional)"
                ref={(el) => autoGrow(el, () => settings.negative)} onInput={(e) => set("negative", e.currentTarget.value)} onKeyDown={runOnEnter} />
            </Show>
            <Show when={model().audio.languages && (speaking() || settings.lyrics.trim())}>
              <Select label="Language" value={settings.language} onChange={(language) => set("language", language)} options={[
                { value: "", label: kind() === "voice" ? "Text in English" : speaking() ? "Language of the text" : "Lyrics in English" },
                ...model().audio.languages!.map((value) => ({ value, label: languageNames.of(value) ?? value })),
              ]} />
            </Show>
            <Show when={action() !== "split" && model().audio.savedVoice !== "rvc"}>
              <div class="paint-generate-numbers">
                <Show when={action() === "extend"}>
                  <NumberField label="Add" title="How much to add (seconds)" value={settings.more} min={5} max={mostAdded} decimals={0} suffix=" s" onCommit={(v) => set("more", v)} />
                </Show>
                <Show when={making() && !speaking()}>
                  <NumberField label="Seconds" title="How long the sound is" value={seconds()} min={kind() === "effect" ? 0.5 : 5} max={model().audio.mostSeconds} decimals={1}
                    onCommit={(v) => setIn("seconds", kind(), v)} />
                </Show>
                <Show when={model().audio.meter}>
                  <NumberField label="BPM" title="Tempo (empty: the model picks one)" value={settings.bpm} min={30} max={300} decimals={0} placeholder="Any" onCommit={(v) => set("bpm", v)} onClear={() => set("bpm", null)}
                    button={{ label: `The timeline's tempo, ${props.project.bpm()}`, icon: "activity", disabled: settings.bpm === props.project.bpm(), onClick: () => set("bpm", props.project.bpm()) }} />
                </Show>
                <Show when={!model().audio.fixedSteps && model().audio.steps}>
                  <NumberField label="Steps" title="Sampling steps (empty: the model's own)" value={settings.steps || (model().audio.steps ?? null)} min={1} max={200} decimals={0} placeholder="Model's"
                    onCommit={(v) => set("steps", v)} onClear={() => set("steps", 0)} button={{ label: "The model's steps", icon: "undo", disabled: !settings.steps, onClick: () => set("steps", 0) }} />
                </Show>
                <NumberField label="Seed" title="The same seed and settings make the same sound (empty: a new one each time)" value={settings.seed} min={0} max={2 ** 31 - 1} decimals={0} placeholder="Random"
                  onCommit={(v) => set("seed", v)} onClear={() => set("seed", null)}
                  button={{ label: "A new seed each time", icon: "shuffle", disabled: settings.seed === null, onClick: () => set("seed", null) }} />
              </div>
            </Show>
            <Show when={model().audio.meter}>
              <input class="mw-input mw-box" aria-label="Key" value={settings.key} placeholder="Key, like A minor (optional)" onInput={(e) => set("key", e.currentTarget.value)} />
            </Show>
            <Show when={model().audio.stems}>{(stems) => <p class="paint-hint">Gives {stems().join(", ")}, each on a track of its own.</p>}</Show>
          </>}
        </Show>
        <Show when={chosen() || makingAudio()}>
          <button class="mw-button primary mw-box paint-generate-run" classList={{ on: !!makingAudio() }} title={makingAudio() ? "Stop" : missing() ?? "Ctrl+Enter in a text field does the same"} onClick={() => void generate()}>
            <Show when={makingAudio()} fallback={<Icon name="ai-generate" size={15} />}><span class="mw-spinner" /></Show>
            {makingAudio() ? "Stop" : task()?.run}
          </button>
        </Show>
        <Show when={makingAudio()}>
          {(m) => <p class="paint-hint" role="status">{m().progress ? stageText(m().progress!, "sound") : "Starting"}, {elapsed()}. You can leave this channel meanwhile.</p>}
        </Show>
        <For each={audioTakes()}>
          {(take) => (
            <div class="paint-audio-take mw-box">
              <span class="paint-generate-lora-name" title={take.prompt || take.name}>{take.name}</span>
              <For each={take.files}>
                {(file) => <>
                  <Show when={file.name}><span class="paint-hint">{spokenName(file.name)}</span></Show>
                  <audio controls preload="metadata" src={file.url} aria-label={`${take.name} ${file.name}`.trim()} />
                </>}
              </For>
              <span class="paint-hint">{lengthText(take.files[0]!.seconds)}, {take.model}</span>
              <div class="paint-prompt-buttons">
                <button class="mw-button mw-box" disabled={!props.canEdit || !!adding()} title={take.from?.at !== undefined ? "Add it on a new track, where the sound it was made from starts" : "Add it on a new track at the cursor"} onClick={() => void add(take, true)}>
                  <Show when={adding() === take.id} fallback={<Icon name="columns" size={14} />}><span class="mw-spinner" /></Show> Timeline
                </button>
                <button class="mw-button mw-box" disabled={!props.canEdit || !!adding()} title="Add it to the library only" onClick={() => void add(take, false)}><Icon name="add" size={14} /> Library</button>
                <Show when={take.files.length === 1}>
                  <button class="mw-button mw-box" title="Use it as the sound to change" onClick={() => void change(take)}><Icon name="rename" size={14} /> Change</button>
                </Show>
                <Show when={take.speech && keepsClips()}>
                  <button class="mw-button mw-box" title="Keep this voice, to say other things in it" onClick={() => void saveVoice(take)}><Icon name="mic" size={14} /> Save as voice</button>
                </Show>
                <button class="mw-button mw-box" onClick={() => take.files.forEach((file) => saveBlob(file.blob, takeFile(take, file).name))}><Icon name="download" size={14} /> Save</button>
                <button class="icon-button" title="Remove this sound" aria-label="Remove this sound" onClick={() => dropAudioTake(take)}><Icon name="close" size={14} /></button>
              </div>
            </div>
          )}
        </For>
        <Show when={audioTakes().length}><p class="paint-hint">Sounds stay here until the app closes: add or save the ones to keep.</p></Show>
      </div>
    </Section>
  );
}
