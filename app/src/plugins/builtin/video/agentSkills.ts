// Agent skills of Video channels: what clips and timelines there are, clips from other channels, editing a timeline in
// steps, and looking at its frames.
import { imageForModel } from "../../../agents/images";
import { findChannel, rowsOfChannels, type Channel } from "../../../agents/skillKit";
import { contentBlob } from "../../../core/content";
import { prepareUpload } from "../../../core/files";
import type { VideoModelInfo } from "../../../core/videoGen";
import { directsVideo, promptOutline, withFrameLine, type VideoMode } from "../../../core/videoPrompts";
import { videoQualities, videoSize, type VideoInput } from "../../../core/videoSpec";
import { fitted, mostContinuedSeconds, referenceSide, videoShapes, within } from "../generate/frames";
import { sampledWith } from "../generate/sampling";
import { Changes } from "../../batch";
import type { AgentIndexer, AgentSkill, BotContext, ImageEffect } from "../../types";
import { paintBlends } from "../canvas/blends";
import { makeCanvas } from "../canvas/makeCanvas";
import { trackColors } from "../media/colors";
import { freeName } from "../media/createRows";
import { eases, withKeyAt, type Ease } from "../media/keyframes";
import { timelineEnd } from "../media/regions";
import { audioEffectLines, effectLine, effectValues, flagIn, has, named, numberIn, parseSteps, runSteps, saveSteps, stepsHelp, timelineLines, type Step, type StepKit } from "../media/timelineSteps";
import { settingKind } from "../media/image/effectStack";
import { fileFrom } from "../media/sourceClips";
import type { Project } from "./compositor";
import { atRate, clipLength } from "./editing";
import {
  clipColumns, kindOfFile, localTime, plainLook, plainMask, plainTitle, regionColumns, tables, timelineColumns, titleStyles, toClip, toRegion, toTimeline, toTrack, trackColumns, transitions,
  type Clip, type Look, type LookEffect, type Region, type Timeline, type Title, type Track, type TransitionType,
} from "./model";

const stillSeconds = 5;
const mostFrames = 6;
const newVideo = { width: 1920, height: 1080, fps: 30, background: "#000000", bpm: 120, gain: 1, effects: [] }; /* lint-allow: a new timeline's own background */

type Rows = Parameters<typeof toClip>[0][];
const rows = (context: BotContext, table: string, channel: { id: number }) => rowsOfChannels(context, "video", table, [channel]) as Promise<Rows>;

async function read(context: BotContext, channel: Channel) {
  const [clips, timelines, tracks, regions] = await Promise.all([tables.clips, tables.timelines, tables.tracks, tables.regions].map((t) => rows(context, t, channel)));
  const all = { timelines: timelines!.map(toTimeline), tracks: tracks!.map(toTrack).sort((a, b) => a.position - b.position || a.id - b.id), regions: regions!.map(toRegion) };
  const regionsOf = (id: number) => all.regions.filter((r) => r.timelineId === id);
  // A timeline used as a clip is as long as it is now.
  const list = clips!.map(toClip).map((clip): Clip => {
    const inner = all.timelines.find((t) => t.id === clip.made.timelineId);
    return inner ? { ...clip, name: inner.name, width: inner.width, height: inner.height, fps: inner.fps, hasSound: true, duration: timelineEnd(regionsOf(inner.id)) } : clip;
  });
  const project: Project = {
    clip: (id) => list.find((c) => c.id === id), timeline: (id) => all.timelines.find((t) => t.id === id), tracksOf: (id) => all.tracks.filter((t) => t.timelineId === id), regionsOf,
  };
  return { clips: list, timelines: all.timelines, project };
}

const nameOf = (project: Project) => (r: Region) =>
  r.kind === "title" ? `title "${(r.look.title?.text ?? "").replace(/\s+/g, " ").slice(0, 40)}"` : r.kind === "adjust" ? "adjustment" : project.clip(r.clipId)?.name ?? "missing clip";
const lookOf = ({ look }: Region) => [
  (look.x || look.y) && `x ${Math.round(look.x)} y ${Math.round(look.y)}`, look.scale !== 1 && `scale ${look.scale}`, look.angle && `angle ${look.angle}`, look.opacity !== 1 && `opacity ${look.opacity}`,
  look.reverse && "reversed", look.transition && `${look.transition.type} ${look.transition.length} s`, ...look.effects.map((e) => e.type), ...Object.keys(look.keys).map((k) => `${k} changes over time`),
].filter(Boolean).map(String);
const linesOf = (project: Project, t: Timeline) =>
  [`Timeline "${t.name}", ${t.width}x${t.height}, ${t.fps} fps, ${Number(timelineEnd(project.regionsOf(t.id)).toFixed(2))} s, tracks from top to bottom:`,
    ...timelineLines(project.tracksOf(t.id), project.regionsOf(t.id), nameOf(project), lookOf)].join("\n");

const pictureEffects = async (): Promise<ImageEffect[]> => (await import("../../registry")).imageEffects();

const numbers = { x: [-10000, 10000], y: [-10000, 10000], scale: [0.01, 50], angle: [-3600, 3600], opacity: [0, 1] } as const;
const crops = { crop_left: "cropLeft", crop_right: "cropRight", crop_top: "cropTop", crop_bottom: "cropBottom" } as const;
const titleNumbers = { size: [4, 2000], weight: [100, 900], outline: [0, 1], shadow: [0, 1], box: [0, 1], line_height: [0.5, 4], width: [0.05, 1] } as const;
const color = (step: Step, key: string) => {
  const value = String(step[key]);
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${key} is a color like #ffcc00.`);
  return value;
};
const oneOf = <V extends string>(step: Step, key: string, list: readonly V[]): V => {
  const found = list.find((v) => v === String(step[key]).trim().toLowerCase());
  if (!found) throw new Error(`${key} is one of: ${list.join(", ")}.`);
  return found;
};

function titleWith(title: Title, step: Step): Title {
  const out: Title = { ...title };
  if (has(step, "text")) out.text = String(step.text);
  if (has(step, "font")) out.font = String(step.font);
  for (const [key, [min, max]] of Object.entries(titleNumbers)) {
    const value = numberIn(step, key, min, max);
    if (value !== undefined) (out as unknown as Record<string, number>)[key === "line_height" ? "lineHeight" : key] = value;
  }
  if (has(step, "color")) out.color = color(step, "color");
  if (has(step, "outline_color")) out.outlineColor = color(step, "outline_color");
  if (has(step, "box_color")) out.boxColor = color(step, "box_color");
  if (has(step, "align")) out.align = oneOf(step, "align", ["left", "center", "right"]);
  out.italic = flagIn(step, "italic") ?? out.italic;
  out.caption = flagIn(step, "caption") ?? out.caption;
  return out;
}

export function lookWith(look: Look, step: Step): Look {
  const out: Look = { ...look };
  for (const [key, [min, max]] of Object.entries(numbers)) {
    const value = numberIn(step, key, min, max);
    if (value !== undefined) (out as unknown as Record<string, number>)[key] = value;
  }
  for (const [key, column] of Object.entries(crops)) out[column] = numberIn(step, key, 0, 0.95) ?? out[column];
  if (has(step, "fit")) out.fit = oneOf(step, "fit", ["fit", "fill", "none"]);
  if (has(step, "blend")) out.blend = oneOf(step, "blend", paintBlends);
  out.flipX = flagIn(step, "flip_x") ?? out.flipX;
  out.flipY = flagIn(step, "flip_y") ?? out.flipY;
  out.reverse = flagIn(step, "reverse") ?? out.reverse;
  if (step.transition === null || step.transition === "none") out.transition = null;
  else if (has(step, "transition")) {
    const wanted = (typeof step.transition === "object" ? step.transition : { type: step.transition }) as Step;
    out.transition = { type: oneOf(wanted, "type", Object.keys(transitions) as TransitionType[]), length: numberIn(wanted, "length", 0.05, 10) ?? 0.5 };
  }
  if (step.mask === null || step.mask === "none") out.mask = null;
  else if (has(step, "mask")) {
    const wanted = step.mask as Step;
    const mask = { ...(look.mask ?? plainMask) };
    for (const key of ["x", "y", "w", "h", "angle", "feather"] as const) mask[key] = numberIn(wanted, key) ?? mask[key];
    if (has(wanted, "shape")) mask.shape = oneOf(wanted, "shape", ["rect", "ellipse"]);
    mask.invert = flagIn(wanted, "invert") ?? mask.invert;
    out.mask = mask;
  }
  if (out.title) out.title = titleWith(out.title, step);
  return out;
}

const keyNames = [...Object.keys(numbers), ...Object.values(crops)];

export function videoKit(clips: Clip[], effects: ImageEffect[]): StepKit<Timeline, Track, Region> {
  const plain = { offset: 0, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [], steady: null };
  const forSound = (t: Track) => /sound|audio|music|voice/i.test(t.name);
  return {
    clips,
    stillSeconds: (clip) => ((clip as Clip).kind === "image" ? stillSeconds : null),
    newTrack: ({ tracks }, name) => ({
      timelineId: 0, name: name ?? `Track ${tracks.length + 1}`, gain: 1, pan: 0, mute: false, solo: false, mono: false, hidden: false, effects: [],
      position: name && /sound|audio|music|voice/i.test(name) ? (tracks.at(-1)?.position ?? -1) + 1 : (tracks[0]?.position ?? 1) - 1, color: trackColors[tracks.length % trackColors.length]!,
    }),
    // Sound from the bottom, pictures on the lowest track above it, titles on top.
    tracksFor: ({ tracks }, clip) => (!clip ? tracks.slice(0, 1).filter((t) => !forSound(t)) : (clip as Clip).kind === "audio" ? tracks.filter(forSound).reverse() : tracks.filter((t) => !forSound(t)).reverse()),
    newRegion: (clipId, start, length) => ({ ...plain, kind: "clip", clipId, start, length, look: structuredClone(plainLook) }),
    setRegion: (r, step) => ({ ...r, look: lookWith(r.look, step) }),
    clipLength: (r) => clipLength(r, clips.find((c) => c.id === r.clipId)),
    atRate: (r, rate) => ({ ...r, look: atRate(r, rate) }),
    setTrack: (t, step) => ({ ...t, hidden: flagIn(step, "hidden") ?? t.hidden }),
    setTimeline: (m, step) => ({ ...m, width: Math.round(numberIn(step, "width", 16, 7680) ?? m.width), height: Math.round(numberIn(step, "height", 16, 7680) ?? m.height),
      fps: numberIn(step, "fps", 1, 120) ?? m.fps, background: has(step, "background") ? color(step, "background") : m.background }),
    steps: {
      title(state, step, tools) {
        const style = titleStyles.find((s) => s.label.toLowerCase() === String(step.style ?? "title").trim().toLowerCase());
        if (!style) throw new Error(`style is one of: ${titleStyles.map((s) => s.label.toLowerCase()).join(", ")}.`);
        const { title, ...place } = style.look(state.timeline.height);
        const start = numberIn(step, "at", 0) ?? 0;
        const length = numberIn(step, "length", 0.05) ?? stillSeconds;
        const look = lookWith({ ...structuredClone(plainLook), ...place, fit: "none", title: { ...plainTitle, ...title } }, step);
        const fades = { fadeIn: Math.min(length, numberIn(step, "fade_in", 0) ?? 0), fadeOut: Math.min(length, numberIn(step, "fade_out", 0) ?? 0) };
        const region: Region = { ...plain, ...fades, kind: "title", clipId: 0, start, length, look, id: tools.nextId(), timelineId: state.timeline.id, trackId: tools.trackAt(step, null, start, length).id };
        state.regions = [...state.regions, region];
        state.last = region.id;
      },
      adjustment(state, step, tools) {
        const start = numberIn(step, "at", 0) ?? 0;
        const length = numberIn(step, "length", 0.05) ?? stillSeconds;
        const region: Region = { ...plain, kind: "adjust", clipId: 0, start, length, look: lookWith(structuredClone(plainLook), step), id: tools.nextId(), timelineId: state.timeline.id, trackId: tools.trackAt(step, null, start, length).id };
        state.regions = [...state.regions, region];
        state.last = region.id;
      },
      picture_effect(_state, step, tools) {
        const effect = effects.find((e) => e.label.toLowerCase() === String(step.type ?? "").trim().toLowerCase());
        if (!effect) throw new Error(`No picture effect "${String(step.type ?? "")}": see video_effects.`);
        const kind = settingKind(effect);
        const parameters = kind.parameters ?? [];
        const values = effectValues(parameters, step.values);
        tools.change(tools.regionsOf(step).map((r) => r.id), (r) => {
          const now = r.look.effects.find((e) => e.type === kind.type);
          const others = r.look.effects.filter((e) => e !== now);
          const next: LookEffect = { type: kind.type, on: true, ...(now?.keys ? { keys: now.keys } : {}), values: { ...Object.fromEntries(parameters.map((p) => [p.key, p.default])), ...now?.values, ...values } };
          return { ...r, look: { ...r.look, effects: flagIn(step, "remove") ? others : [...others, next] } };
        });
      },
      key(_state, step, tools) {
        const name = String(step.name ?? "");
        const at = numberIn(step, "at", 0);
        const value = numberIn(step, "value");
        if (!keyNames.includes(name) || at === undefined || value === undefined) throw new Error(`A key needs at, value and name, one of: ${keyNames.join(", ")}.`);
        const ease: Ease = has(step, "ease") ? oneOf(step, "ease", eases.map((e) => e.value)) : "smooth";
        tools.change(tools.regionsOf(step).map((r) => r.id), (r) =>
          ({ ...r, look: { ...r.look, keys: { ...r.look.keys, [name]: withKeyAt(r.look.keys[name] ?? [], localTime(r, at), value, ease) } } }));
      },
    },
  };
}

export const videoSkills: AgentSkill[] = [{
  name: "video_list",
  description: "Lists a Video channel's clips (library) and its timelines, with the ids of the regions on each track.",
  args: { channel: "string" },
  permissions: ["read:video"], channelType: "video",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "video");
    const { clips, timelines, project } = await read(context, channel);
    const about = (c: Clip) => [c.kind, c.duration && `${c.duration.toFixed(1)} s`, c.width && `${c.width}x${c.height}`, c.kind === "video" && !c.hasSound && "no sound"].filter(Boolean).join(", ");
    return [`Clips in #${channel.name}:\n${clips.map((c) => `- ${c.name} (${about(c)})`).join("\n") || "none"}`, ...timelines.map((t) => linesOf(project, t))].join("\n\n");
  },
}, {
  name: "video_add",
  description: "Adds a video, picture or sound from another channel (Files, Image, Design, Audio ...) to a Video channel's clips. It keeps up with later versions of that file.",
  args: { channel: "string", from_channel: "string", file: "string" },
  permissions: ["read:video", "write:video"], channelType: "video",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "video");
    const { from, item } = await fileFrom(context, channel, args.from_channel, args.file, (i) => !!kindOfFile(i));
    const { clips } = await read(context, channel);
    const have = clips.find((c) => c.link?.channelId === from.id && c.link.itemId === item.id && !c.link.locked);
    if (have) return `"${have.name}" is there already.`;
    const [{ describeFile }, { convert }] = await Promise.all([import("./clipFiles"), import("../../convert")]);
    const about = await describeFile(new File([await contentBlob(item.url, item.mime)], item.name, { type: item.mime }), convert);
    const name = freeName(item.name, clips);
    const changes = new Changes();
    changes.insert(tables.clips, { channel_id: channel.id, ...clipColumns({
      name, url: item.url, previewUrl: "", mime: item.mime, size: item.size, ...about, made: {}, link: { channelId: from.id, itemId: item.id, locked: false },
    }) });
    await changes.send(context.write("video"));
    return `Added "${name}" (${about.kind}${about.duration ? `, ${about.duration.toFixed(1)} s` : ""}${about.width ? `, ${about.width}x${about.height}` : ""}) to #${channel.name}.`;
  },
}, {
  name: "video_arrange",
  description: `Edits a Video channel's timeline (a new name makes one, 1920x1080 at 30 fps). ${stepsHelp}`
    + "Also here: add and set take x, y (pixels from the middle), scale, angle, opacity, fit (fit, fill, none), blend, crop_left/right/top/bottom (shares), flip_x, flip_y, reverse, mask ({shape,x,y,w,h,feather,invert} in shares) "
    + `and transition ({"type","length"} from the clip before it: ${Object.keys(transitions).join(", ")}). `
    + `{"do":"title","text","style" (title, lower third, subtitle, credits),"at","length","size","color","font","align","outline","shadow","box", ...}; set changes those too. `
    + `{"do":"picture_effect","region","type","values"} (types: video_effects), {"do":"adjustment","at","length"} is a region whose picture effects work on all tracks below it. `
    + `{"do":"key","region","name" (x, scale, opacity ...),"at","value","ease"} animates a value: give two or more. timeline also takes width, height, fps, background; track takes hidden. `
    + "The first track is on top. Look at the result with video_look.",
  args: { channel: "string", timeline: "string", steps: "string" },
  permissions: ["read:video", "write:video"], channelType: "video",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "video");
    const steps = parseSteps(args.steps);
    const { clips, timelines, project } = await read(context, channel);
    const wanted = String(args.timeline ?? "").trim();
    if (!wanted) throw new Error("Name the timeline, or a new one to make.");
    const found = timelines.find((t) => t.name.toLowerCase() === wanted.toLowerCase());
    const timeline: Timeline = found ?? { ...newVideo, id: -1, name: wanted };
    const before = { timeline, tracks: found ? project.tracksOf(found.id) : [], regions: found ? project.regionsOf(found.id) : [] };
    const start = found ? before : { ...before, tracks: ["Video 2", "Video 1", "Sound"].map((name, i): Track => ({
      id: -10 - i, timelineId: -1, name, position: i, gain: 1, pan: 0, mute: false, solo: false, mono: false, hidden: false, effects: [], color: trackColors[i]!,
    })) };
    const after = runSteps(start, steps, videoKit(clips, await pictureEffects()));
    const changes = new Changes();
    saveSteps(changes, channel.id, before, after, { ...tables, timelineColumns, trackColumns, regionColumns } as never);
    await changes.send(context.write("video"));
    const now = await read(context, channel);
    const saved = now.timelines.find((t) => t.name === after.timeline.name);
    return saved ? linesOf(now.project, saved) : `Changed "${after.timeline.name}".`;
  },
}, {
  name: "video_look",
  description: `Shows frames of a Video channel's timeline, one for each time in times (seconds, like "0.5, 3, 7"; up to ${mostFrames}; empty: three across it), so you can see how it looks.`,
  args: { channel: "string", timeline: "string", times: "string" },
  permissions: ["read:video"], channelType: "video", lookup: true, sees: true,
  async run(context, args, env) {
    const channel = await findChannel(context, String(args.channel), "video");
    const { timelines, project } = await read(context, channel);
    const timeline = named(timelines, args.timeline, "timeline");
    const end = timelineEnd(project.regionsOf(timeline.id));
    if (!end) throw new Error(`"${timeline.name}" is empty.`);
    const asked = (String(args.times ?? "").match(/\d+(?:\.\d+)?/g) ?? []).map(Number).slice(0, mostFrames);
    const times = (asked.length ? asked : [end * 0.1, end * 0.5, end * 0.9]).map((t) => Math.min(t, Math.max(0, end - 1 / timeline.fps)));
    const [{ Compositor, Footage }, { convert }, { linkContext }, workspaces, effects] = await Promise.all([
      import("./compositor"), import("../../convert"), import("../../../core/links"), import("../../../core/workspaces"), pictureEffects()]);
    const own = workspaces.findChannel(context.workspaceId, channel.id);
    if (!own) throw new Error("That channel is no longer there.");
    const signal = AbortSignal.timeout(60_000);
    const footage = new Footage({ files: linkContext(context.workspaceId, own).files, convert }, true, signal);
    const compositor = new Compositor(project, footage, () => effects);
    try {
      const images: string[] = [];
      for (const time of times) {
        const canvas = makeCanvas(timeline.width, timeline.height);
        await compositor.draw(canvas, timeline.id, time);
        images.push(await imageForModel(canvas.toDataURL("image/png"), "image/png", null, env.imageSide));
      }
      return { text: `"${timeline.name}" at ${times.map((t) => `${Number(t.toFixed(2))} s`).join(", ")}.`, images };
    } finally {
      compositor.close();
      footage.close();
    }
  },
}, {
  name: "video_effects",
  description: "Lists the picture effects (and the sound effects) for video_arrange, with their settings, ranges and usual values. find: part of a name or category, to list fewer.",
  args: { find: "string" },
  permissions: ["read:video"], channelType: "video", lookup: true,
  async run(_context, args) {
    const wanted = String(args.find ?? "").trim().toLowerCase();
    const fits = (line: string) => !wanted || line.toLowerCase().includes(wanted);
    const picture = (await pictureEffects()).filter((e) => fits(`${e.label} ${e.category ?? ""}`)).map((e) => effectLine(e.label, settingKind(e).parameters));
    return `Picture effects (picture_effect):\n${picture.join("\n") || "none"}\n\nSound effects (effect):\n${audioEffectLines().filter(fits).join("\n") || "none"}`;
  },
}];

const pictureOf = async (clips: Clip[], name: string) => {
  const clip = named(clips.filter((c) => c.kind === "image"), name, "picture among the clips");
  const picture = await createImageBitmap(await contentBlob(clip.url, clip.mime));
  const canvas = makeCanvas(picture.width, picture.height);
  canvas.getContext("2d")!.drawImage(picture, 0, 0);
  picture.close();
  return canvas;
};

export const videoAiSkills: AgentSkill[] = [{
  name: "video_models",
  description: "Lists the video models offered for video_generate: what each can start from, its lengths and steps, and the LoRAs of its family.",
  args: {},
  permissions: ["read:video"], channelType: "video", ai: "image", lookup: true,
  async run(context) {
    const [models, loras] = await Promise.all([context.aiVideoModels(), context.aiImageModels().catch(() => [])]);
    if (!models.length) return "No video model is offered: one has to be downloaded on an AI Node (Settings > AI).";
    return models.map(({ id, baseModel, family, steps, cfg, video }) => {
      const own = loras.filter((l) => l.kind === "lora" && l.family === family);
      return [
        `- ${id} (${baseModel}, family ${family ?? "unknown"}${steps ? `, ${steps} steps` : ""}${cfg ? `, CFG ${cfg}` : ""}${video.fixedSteps ? ", steps are fixed" : ""}): from text${video.inputs.length ? `, ${video.inputs.join(", ")}` : ""}${video.continues ? ", carries on a video" : ""}.`,
        `  Usually ${video.seconds} s, up to ${video.mostSeconds} s, ${video.fps} fps${video.sound ? ", with sound" : ", silent"}${video.mostReferences ? `, up to ${video.mostReferences} references` : ""}.`,
        directsVideo(family) ? `  Wants director's notes, with these parts:\n${promptOutline({ mode: "text", seconds: video.seconds, references: 0 })}` : "",
        video.terms ? `  ${video.terms.text}` : "",
        own.length ? `  LoRAs: ${own.map((l) => `${l.id}${l.trainedWords.length ? ` (${l.trainedWords.slice(0, 5).join(", ")})` : ""}`).join("; ")}` : "",
      ].filter(Boolean).join("\n");
    }).join("\n");
  },
}, {
  name: "video_generate",
  description: "Makes a video with a video model (on an AI Node) and adds it to a Video channel's clips, and at the end of `timeline` (or at `at` seconds) when one is named. "
    + "It can start at a picture (first), end at one (last), take people and things from pictures (references, names separated by \";\") or carry on a clip (continue): names of the channel's clips, "
    + `brought in with video_add. shape is ${videoShapes.join(", ")} (empty: the timeline's or the picture's), quality ${videoQualities.map((q) => q.value).join(", ")} (empty: 480p). `
    + "seconds, steps and cfg empty are the model's own. loras is a JSON string like [{\"model\":\"id from video_models\",\"weight\":0.8}]. model is an id from video_models (empty: the first that fits). It takes minutes: "
    + "if still working, repeat the call with identical arguments until you get the result.",
  args: { channel: "string", prompt: "string", name: "string", negative: "string", model: "string", first: "string", last: "string", references: "string", continue: "string",
    shape: "string", quality: "string", seconds: "number", seed: "number", steps: "number", cfg: "number", loras: "string", timeline: "string", at: "number" },
  permissions: ["read:video", "write:video"], channelType: "video", ai: "image",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "video");
    const given = (key: string) => String(args[key] ?? "").trim();
    const prompt = given("prompt");
    if (!prompt) throw new Error("Say what the video shows in prompt.");
    const { clips, timelines, project } = await read(context, channel);
    const timeline = given("timeline") ? named(timelines, given("timeline"), "timeline") : null;
    const wantedReferences = given("references").split(";").map((n) => n.trim()).filter(Boolean);
    const mode: VideoMode = given("continue") ? "continue" : wantedReferences.length ? "references" : given("first") && given("last") ? "both" : given("first") ? "first" : given("last") ? "last" : "text";
    const inputs: VideoInput[] = mode === "both" ? ["first", "last"] : mode === "text" || mode === "continue" ? [] : [mode];
    const fits = ({ video }: VideoModelInfo) => (mode === "continue" ? video.continues : inputs.every((i) => video.inputs.includes(i)));
    const models = await context.aiVideoModels();
    const model = given("model") ? named(models.map((m) => ({ ...m, name: m.id, id: 0, model: m })), given("model"), "video model").model : models.find(fits);
    if (!model || !fits(model)) throw new Error(`No video model ${given("model") ? "like that " : ""}can do this. See video_models.`);
    const { video } = model;

    const [first, last, references] = await Promise.all([
      inputs.includes("first") ? pictureOf(clips, given("first")) : null, inputs.includes("last") ? pictureOf(clips, given("last")) : null,
      Promise.all(wantedReferences.slice(0, video.mostReferences || 1).map((n) => pictureOf(clips, n)))]);
    const source = mode === "continue" ? named(clips.filter((c) => c.kind === "video"), given("continue"), "video among the clips") : null;
    const seconds = Math.min(video.mostSeconds, numberIn(args, "seconds", 1) ?? video.seconds);
    if (source && source.duration + seconds > mostContinuedSeconds) throw new Error(`The whole video can be ${mostContinuedSeconds} seconds at most.`);
    const shape = given("shape") ? oneOf(args, "shape", videoShapes).split(":").map(Number) : null;
    const like = source ?? first ?? last ?? timeline ?? { width: 16, height: 9 };
    const quality = has(args, "quality") ? oneOf(args, "quality", videoQualities.map((q) => q.value)) : "480p";
    const { width, height } = videoSize(shape?.[0] ?? like.width, shape?.[1] ?? like.height, quality, video.sizeStep);
    const sampling = sampledWith(args, given("loras") ? await context.aiImageModels() : [], model, "video_models");
    const plan = { mode, seconds, references: references.length };
    const made = await context.aiVideo({
      model: model.id, prompt: directsVideo(model.family) ? withFrameLine(prompt, plan) : prompt, negativePrompt: given("negative") || undefined, width, height, seconds,
      seed: numberIn(args, "seed", 0), ...sampling, steps: video.fixedSteps ? undefined : sampling.steps,
      first: first ? fitted(first, width, height) : undefined, last: last ? fitted(last, width, height) : undefined,
      references: references.length ? references.map((r) => within(r, referenceSide)) : undefined,
      video: source ? await contentBlob(source.url, source.mime) : undefined,
    });

    const [{ playable }, { describeFile }, { convert }] = await Promise.all([import("../generate/videoTakes"), import("./clipFiles"), import("../../convert")]);
    const blob = await playable(made, AbortSignal.timeout(300_000));
    const extension = blob.type.includes("webm") ? "webm" : "mp4";
    const name = freeName(`${(given("name") || prompt.replace(/\s+/g, " ").slice(0, 40)).replace(/[\\/:*?"<>|]+/g, "-").trim() || "Video"}.${extension}`, clips);
    const file = new File([blob], name, { type: blob.type || "video/mp4" });
    const [about, upload] = await Promise.all([describeFile(file, convert), prepareUpload(file, { workspaceId: context.workspaceId })]);
    const changes = new Changes();
    const credits = [{ made: `Made with ${model.id}` }];
    const clip = changes.insert(tables.clips, { channel_id: channel.id, ...clipColumns({
      name, url: upload.url, previewUrl: "", mime: file.type, size: upload.file.size, ...about, made: { credits }, link: null,
    }) });
    const start = numberIn(args, "at", 0) ?? (timeline ? timelineEnd(project.regionsOf(timeline.id)) : 0);
    if (timeline) {
      const state = { timeline, tracks: project.tracksOf(timeline.id), regions: project.regionsOf(timeline.id), last: null };
      const kit = videoKit(clips, []);
      const free = kit.tracksFor(state, null).concat(state.tracks).find((t) => !/sound|audio|music|voice/i.test(t.name)
        && !state.regions.some((r) => r.trackId === t.id && r.start < start + about.duration && r.start + r.length > start));
      const track = free?.id ?? changes.insert(tables.tracks, { channel_id: channel.id, ...trackColumns(kit.newTrack(state, undefined)), timeline_id: timeline.id });
      const { clipId: _, ...region } = kit.newRegion(0, start, about.duration);
      changes.insert(tables.regions, { channel_id: channel.id, ...regionColumns(region), timeline_id: timeline.id, track_id: track, clip_id: clip });
    }
    await changes.send(context.write("video"));
    return `Added "${name}" (${about.duration.toFixed(1)} s, ${about.width}x${about.height}) to #${channel.name}${timeline ? `, on "${timeline.name}" at ${start.toFixed(1)} s` : ""}, made with ${model.id}.`;
  },
}];

export const videoIndex: AgentIndexer = {
  permissions: ["read:video"], noun: "clips",
  async items(context, channels) {
    return (await rowsOfChannels(context, "video", tables.clips, channels)).map((r) => ({ channelId: Number(r.channel_id), id: Number(r.id), label: String(r.name ?? "") }));
  },
};
