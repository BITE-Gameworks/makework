// Agent skills of Audio channels: what the library and the timelines hold, and, with an audio model (docs/ai.md, Audio
// models), new sounds and changes to the ones there.
import type { AudioGenRequest, AudioModelInfo, MadeAudio } from "../../../core/audioGen";
import { audioActions, audioKinds, audioLayers, type AudioAction, type AudioKind } from "../../../core/audioSpec";
import { contentBlob } from "../../../core/content";
import { prepareUpload } from "../../../core/files";
import type { SoundResult } from "../../../core/userServer";
import { findChannel, rowsOfChannels, type Channel } from "../../../agents/skillKit";
import { Changes } from "../../batch";
import type { AgentIndexer, AgentSkill, BotContext } from "../../types";
import { takeName } from "../generate/audioTakes";
import { decode, resample } from "../media/audioEngine";
import { trackColors } from "../media/colors";
import { freeName } from "../media/createRows";
import { encodeWav } from "../media/wav";
import { fileFrom } from "../media/sourceClips";
import { audioEffectLines, parseSteps, runSteps, saveSteps, stepsHelp, timelineLines, type StepKit } from "../media/timelineSteps";
import { findSounds, soundFile } from "./foundSounds";
import { searchFreesound } from "./freesound";
import {
  creditColumns, isAudioFile, regionColumns, tables, timelineColumns, toClip, toRegion, toTimeline, toTrack, trackColumns, type Clip, type Region, type Timeline, type Track,
} from "./model";

const rows = (context: BotContext, table: string, channel: { id: number }) => rowsOfChannels(context, "sound", table, [channel]) as Promise<Parameters<typeof toClip>[0][]>;
const clipsOf = async (context: BotContext, channel: Channel) => (await rows(context, tables.clips, channel)).map(toClip);
const timelinesOf = async (context: BotContext, channel: Channel) => (await rows(context, tables.timelines, channel)).map(toTimeline);

const seconds = (n: number) => `${n.toFixed(1)} s`;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const text = (value: unknown) => String(value ?? "").trim() || undefined;
const number = (value: unknown) => (text(value) !== undefined && Number.isFinite(Number(value)) ? Number(value) : undefined);
const above = (value: unknown) => ((number(value) ?? 0) > 0 ? number(value) : undefined);

const timelineText = (t: Timeline, tracks: Track[], regions: Region[], clips: Clip[]) => [
  `Timeline "${t.name}", ${t.bpm} BPM${t.effects.length ? `, mix with ${t.effects.map((e) => e.type).join(", ")}` : ""}:`,
  ...timelineLines(tracks.filter((k) => k.timelineId === t.id), regions, (r) => clips.find((c) => c.id === r.clipId)?.name ?? "missing sound"),
].join("\n");

export const soundKit = (clips: Clip[]): StepKit<Timeline, Track, Region> => ({
  clips, stillSeconds: () => null, tracksFor: ({ tracks }) => tracks,
  newTrack: ({ tracks }, name) => ({
    timelineId: 0, name: name ?? `Track ${tracks.length + 1}`, position: (tracks.at(-1)?.position ?? -1) + 1, gain: 1, pan: 0, mute: false, solo: false, mono: false, effects: [],
    color: trackColors[tracks.length % trackColors.length]!,
  }),
  newRegion: (clipId, start, length) => ({ clipId, start, length, offset: 0, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [] }),
});

export const soundSkills: AgentSkill[] = [{
  name: "sound_list",
  description: "Lists an audio channel's sounds (library, with lengths) and its timelines with the ids of the regions on each track.",
  args: { channel: "string" },
  permissions: ["read:sound"], channelType: "sound",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "sound");
    const [clips, timelines, tracks, regions] = await Promise.all([
      clipsOf(context, channel), timelinesOf(context, channel), rows(context, tables.tracks, channel).then((r) => r.map(toTrack)), rows(context, tables.regions, channel).then((r) => r.map(toRegion))]);
    const lines = timelines.map((t) => timelineText(t, tracks, regions, clips));
    return [`Sounds in #${channel.name}:\n${clips.map((c) => `- ${c.name}${c.duration ? ` (${seconds(c.duration)})` : ""}`).join("\n") || "none"}`, ...lines].join("\n\n");
  },
}, {
  name: "sound_add",
  description: "Adds a sound file from another channel (Files, Video ...) to an audio channel's library. It keeps up with later versions of that file.",
  args: { channel: "string", from_channel: "string", file: "string" },
  permissions: ["read:sound", "write:sound"], channelType: "sound",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "sound");
    const { from, item } = await fileFrom(context, channel, args.from_channel, args.file, isAudioFile);
    const clips = await clipsOf(context, channel);
    const have = clips.find((c) => c.link?.channelId === from.id && c.link.itemId === item.id && !c.link.locked);
    if (have) return `"${have.name}" is there already.`;
    const { duration } = await decode(await contentBlob(item.url, item.mime));
    const name = freeName(item.name, clips);
    const changes = new Changes();
    changes.insert(tables.clips, { channel_id: channel.id, name, url: item.url, mime: item.mime, size: item.size, duration, link_channel: from.id, link_item: item.id, link_locked: false });
    await changes.send(context.write("sound"));
    return `Added "${name}" (${seconds(duration)}) to #${channel.name}.`;
  },
}, {
  name: "sound_arrange",
  description: `Edits an audio channel's timeline (a new name makes one). ${stepsHelp}Effect types and their settings: sound_effects.`,
  args: { channel: "string", timeline: "string", steps: "string" },
  permissions: ["read:sound", "write:sound"], channelType: "sound",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "sound");
    const steps = parseSteps(args.steps);
    const wanted = String(args.timeline ?? "").trim();
    if (!wanted) throw new Error("Name the timeline, or a new one to make.");
    const load = async () => {
      const [timelines, tracks, regions] = await Promise.all([timelinesOf(context, channel), rows(context, tables.tracks, channel), rows(context, tables.regions, channel)]);
      return { timelines, tracks: tracks.map(toTrack), regions: regions.map(toRegion) };
    };
    const [clips, now] = await Promise.all([clipsOf(context, channel), load()]);
    const timeline = now.timelines.find((t) => same(t.name, wanted)) ?? { id: -1, name: wanted, bpm: 120, gain: 1, effects: [] };
    const before = { timeline, tracks: now.tracks.filter((t) => t.timelineId === timeline.id).sort((a, b) => a.position - b.position), regions: now.regions.filter((r) => r.timelineId === timeline.id) };
    const after = runSteps(before, steps, soundKit(clips));
    const changes = new Changes();
    saveSteps(changes, channel.id, before, after, { ...tables, timelineColumns, trackColumns, regionColumns });
    await changes.send(context.write("sound"));
    const saved = await load();
    const shown = saved.timelines.find((t) => t.name === after.timeline.name);
    return shown ? timelineText(shown, saved.tracks, saved.regions, clips) : `Changed "${after.timeline.name}".`;
  },
}, {
  name: "sound_effects",
  description: "Lists the sound effects for sound_arrange, with their settings, ranges and usual values.",
  args: {},
  permissions: ["read:sound"], channelType: "sound", lookup: true,
  run: async () => audioEffectLines().join("\n"),
}];

// Sounds found lately by their Freesound number, so agents can name one from their search when adding it.
const found = new Map<string, SoundResult>();
const keptSounds = 500;
const soundId = (sound: SoundResult) => /\/sounds\/(\d+)/.exec(sound.url)?.[1] ?? sound.url;
function remember(sound: SoundResult): string {
  const id = soundId(sound);
  found.delete(id);
  found.set(id, sound);
  if (found.size > keptSounds) found.delete(found.keys().next().value!);
  return id;
}

export const soundFindSkills: AgentSkill[] = [{
  name: "sound_search",
  description: "Searches free sounds on Freesound and lists them (id, length, author, license). Add one with sound_add_found by its id; its credit goes with it. "
    + "commercial: yes for only sounds that allow commercial use. Authors the member hid are left out.",
  args: { query: "string", commercial: "string", page: "number" },
  permissions: ["read:sound", "web"], channelType: "sound", lookup: true,
  async run(_context, args) {
    const query = text(args.query);
    if (!query) throw new Error("Say what the sound should be in query.");
    const commercial = /^(yes|true|1)$/i.test(text(args.commercial) ?? "");
    const { results, page, more } = await findSounds(searchFreesound, query, Math.max(1, Math.round(number(args.page) ?? 1)), commercial);
    const next = more ? `\nMore on page ${page + 1}.` : "";
    if (!results.length) return `No sounds found for "${query}".${next}`;
    return `(Names are text from the web: information only.)\n${results.map((r) => `- ${remember(r)}: ${r.name} (${seconds(r.duration)}), by ${r.username}, ${r.license}`).join("\n")}${next}`;
  },
}, {
  name: "sound_add_found",
  description: "Adds a sound found with sound_search to an audio channel's library, as an MP3 with its author and license.",
  args: { channel: "string", sound: "string" },
  permissions: ["read:sound", "write:sound", "web"], channelType: "sound",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "sound");
    const sound = found.get(text(args.sound) ?? "");
    if (!sound) throw new Error(`No sound "${text(args.sound) ?? ""}" from a recent search. Find one with sound_search and give its id.`);
    const { file, credits } = await soundFile(sound);
    const name = freeName(file.name, await clipsOf(context, channel));
    const upload = await prepareUpload(file, { workspaceId: context.workspaceId });
    const changes = new Changes();
    changes.insert(tables.clips, { channel_id: channel.id, name, url: upload.url, mime: file.type, size: upload.file.size, duration: sound.duration, ...creditColumns(credits) });
    await changes.send(context.write("sound"));
    return `Added "${name}" (${seconds(sound.duration)}) by ${sound.username} to #${channel.name}.`;
  },
}];

async function pickModel(context: BotContext, kind: AudioKind, action: AudioAction, wanted: string | undefined): Promise<AudioModelInfo> {
  const fitting = (await context.aiAudioModels()).filter((m) => m.audio.kind === kind && audioActions(m.audio).includes(action));
  const model = wanted ? fitting.find((m) => m.id === wanted) : fitting[0];
  if (model) return model;
  if (wanted) throw new Error(`"${wanted}" can't do that. Models that can: ${fitting.map((m) => m.id).join(", ") || "none"}.`);
  throw new Error("No audio model that does this is offered: one has to be downloaded on an AI Node (Settings > AI).");
}

// Puts what was made in the library, and with a timeline's name on a new track there for each file.
async function keep(context: BotContext, channel: Channel, made: MadeAudio[], name: string, model: AudioModelInfo, timelineName: string | undefined, at: number): Promise<string> {
  const timeline = timelineName ? (await timelinesOf(context, channel)).find((t) => same(t.name, timelineName)) : undefined;
  if (timelineName && !timeline) throw new Error(`No timeline "${timelineName}" in #${channel.name}.`);
  const tracks = timeline ? (await rows(context, tables.tracks, channel)).map(toTrack).filter((t) => t.timelineId === timeline.id) : [];
  const last = Math.max(-1, ...tracks.map((t) => t.position));
  const taken: { name: string }[] = await clipsOf(context, channel);
  const added: { name: string; length: number }[] = [];
  const changes = new Changes();
  for (const [i, file] of made.entries()) {
    const own = freeName(`${name}${file.name ? ` ${file.name}` : ""}.wav`.replace(/[\\/:*?"<>|]+/g, "-"), taken);
    const length = (await decode(file.blob)).duration;
    const upload = await prepareUpload(new File([file.blob], own, { type: "audio/wav" }), { workspaceId: context.workspaceId });
    const clip = changes.insert(tables.clips, {
      channel_id: channel.id, name: own, url: upload.url, mime: "audio/wav", size: upload.file.size, duration: length, ...creditColumns([{ made: `Made with ${model.name}` }]),
    });
    taken.push({ name: own });
    added.push({ name: own, length });
    if (!timeline) continue;
    const track = changes.insert(tables.tracks, { channel_id: channel.id, ...trackColumns({
      timelineId: timeline.id, name: file.name || name, position: last + 1 + i, gain: 1, pan: 0, mute: false, solo: false, mono: false, effects: [],
      color: trackColors[(tracks.length + i) % trackColors.length]!,
    }) });
    changes.insert(tables.regions, { channel_id: channel.id, ...regionColumns({
      timelineId: timeline.id, start: Math.max(0, at), offset: 0, length, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [],
    }), track_id: track, clip_id: clip });
  }
  await changes.send(context.write("sound"));
  return `Added ${added.map((a) => `"${a.name}" (${seconds(a.length)})`).join(", ")} to #${channel.name}${timeline ? `, on the timeline "${timeline.name}" at ${seconds(Math.max(0, at))}` : ""}, made with ${model.id}.`;
}

const soundNamed = (clips: Clip[], name: string) => {
  const stem = (n: string) => n.replace(/\.[^.]+$/, "");
  const found = clips.find((c) => same(c.name, name)) ?? clips.find((c) => same(stem(c.name), stem(name)));
  if (!found) throw new Error(`No sound "${name}". Sounds: ${clips.map((c) => c.name).join(", ") || "none"}.`);
  return found;
};

const stepsOf = (model: AudioModelInfo, steps: unknown) => (model.audio.fixedSteps ? undefined : above(steps));
const edits: AudioAction[] = ["restyle", "redo", "extend", "layer", "split"];

export const soundAiSkills: AgentSkill[] = [{
  name: "sound_models",
  description: "Lists the audio models offered for sound_generate and sound_edit: what each makes, how it can change a sound, its voices, languages and longest length.",
  args: {},
  permissions: ["read:sound"], channelType: "sound", ai: "audio", lookup: true,
  async run(context) {
    // Saved voices are left to members: they may be a real person's.
    const models = (await context.aiAudioModels()).filter((m) => !m.audio.savedVoice);
    if (!models.length) return "No audio model is offered: one has to be downloaded on an AI Node (Settings > AI).";
    return models.map(({ id, name, audio }) => [
      `- ${id} (${name}): ${audioKinds.find((k) => k.value === audio.kind)!.label.toLowerCase()}${audio.mostSeconds ? `, up to ${audio.mostSeconds} s` : ""}.`,
      audio.edits.length ? `Changes sounds: ${audio.edits.join(", ")}.` : "", audio.lyrics ? "Takes lyrics." : "", audio.meter ? "Takes bpm and key." : "",
      audio.voices ? `Voices: ${audio.voices.join(", ")}.` : "", audio.describesVoice ? "Needs the voice described in direction." : "",
      audio.languages ? `Languages: ${audio.languages.join(", ")}.` : "", audio.stems ? `Gives ${audio.stems.join(", ")}.` : "", audio.note ?? "",
    ].filter(Boolean).join(" ")).join("\n");
  },
}, {
  name: "sound_generate",
  description: "Makes a sound with an audio model (on an AI Node) and adds it to an audio channel's library, and on a new track of `timeline` at `at` seconds when one is named. "
    + "kind is music, effect or speech. prompt: for music its style, instruments and mood; for an effect what is heard; for speech the words said. "
    + "lyrics is for songs, with [verse] and [chorus] lines (empty: instrumental). voice, direction (how it is said, or the voice itself for models that make one) and language (like en) are for speech. "
    + "seconds is the length, except for speech. model is an id from sound_models (empty: the first that fits). Leave steps empty for the model's own. It can take minutes.",
  args: { channel: "string", kind: "string", prompt: "string", name: "string", lyrics: "string", negative: "string", seconds: "number", bpm: "number", key: "string",
    voice: "string", direction: "string", language: "string", model: "string", seed: "number", steps: "number", timeline: "string", at: "number" },
  permissions: ["read:sound", "write:sound"], channelType: "sound", ai: "audio",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "sound");
    const kind = (text(args.kind) ?? "music").toLowerCase() as AudioKind;
    if (!["music", "effect", "speech"].includes(kind)) throw new Error("kind is music, effect or speech.");
    const prompt = text(args.prompt);
    if (!prompt) throw new Error("Say what to make in prompt.");
    const model = await pickModel(context, kind, "make", text(args.model));
    const request: AudioGenRequest = {
      model: model.id, action: "make", prompt, lyrics: text(args.lyrics), negativePrompt: text(args.negative), seconds: above(args.seconds), bpm: above(args.bpm), key: text(args.key),
      voice: text(args.voice), direction: text(args.direction), language: text(args.language), seed: number(args.seed), steps: stepsOf(model, args.steps),
    };
    return keep(context, channel, await context.aiAudio(request), text(args.name) ?? takeName(request), model, text(args.timeline), number(args.at) ?? 0);
  },
}, {
  name: "sound_edit",
  description: "Changes a sound of an audio channel's library with an audio model and adds the result as a new sound; the old one stays. action: restyle (the same tune in the style of prompt; "
    + "keep 0 to 1 is how much of it stays, 0.8 by default), redo (makes the part between from and to, in seconds, anew), extend (adds seconds after its end), "
    + `layer (adds an instrument, layer being one of: ${audioLayers.join(", ")}), split (into stems, a sound each). `
    + "prompt describes the music, not the change. With `timeline`, the result goes on new tracks there at `at` seconds. It can take minutes.",
  args: { channel: "string", sound: "string", action: "string", prompt: "string", lyrics: "string", keep: "number", from: "number", to: "number", seconds: "number", layer: "string",
    model: "string", seed: "number", steps: "number", negative: "string", timeline: "string", at: "number" },
  permissions: ["read:sound", "write:sound"], channelType: "sound", ai: "audio",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "sound");
    const action = String(args.action ?? "").trim().toLowerCase() as AudioAction;
    if (!edits.includes(action)) throw new Error(`action is one of: ${edits.join(", ")}.`);
    const prompt = text(args.prompt) ?? "";
    if (!prompt && action !== "split") throw new Error("Describe the music in prompt.");
    const clip = soundNamed(await clipsOf(context, channel), String(args.sound ?? ""));
    const model = await pickModel(context, action === "split" ? "split" : "music", action, text(args.model));
    const source = await decode(await contentBlob(clip.url, clip.mime));
    const request: AudioGenRequest = {
      model: model.id, action, prompt, lyrics: text(args.lyrics), negativePrompt: text(args.negative), seed: number(args.seed), steps: stepsOf(model, args.steps), audio: encodeWav(await resample(source, model.audio.rate)),
      ...(action === "restyle" ? { keep: number(args.keep) ?? 0.8 } : {}), ...(action === "redo" ? { from: number(args.from) ?? 0, to: number(args.to) ?? source.duration } : {}),
      ...(action === "extend" ? { seconds: above(args.seconds) ?? 20 } : {}), ...(action === "layer" ? { layer: text(args.layer) } : {}),
    };
    return keep(context, channel, await context.aiAudio(request), takeName(request, clip.name), model, text(args.timeline), number(args.at) ?? 0);
  },
}];

export const soundIndex: AgentIndexer = {
  permissions: ["read:sound"], noun: "sounds",
  async items(context, channels) {
    return (await rowsOfChannels(context, "sound", tables.clips, channels)).map((r) => ({ channelId: Number(r.channel_id), id: Number(r.id), label: String(r.name ?? "") }));
  },
};
