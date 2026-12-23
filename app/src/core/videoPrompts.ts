// Prompts for video models (docs/ai.md, Prompt Forge). MiniMax H3 was trained on director's notes: a description shot
// by shot with times, then the sound and the music, each under a name of its own. This writes that outline, checks a
// prompt against it, and tells a language model how to write one.
import type { LlmMessage, LlmPart } from "./llm";

export type VideoMode = "text" | "first" | "last" | "both" | "references" | "continue";
export interface VideoPlan { mode: VideoMode; seconds: number; references: number }

export const directsVideo = (family: string | null) => family === "minimax-h3";

const baseSections = ["integrated_multimodal_description", "overall_soundscape", "non_diegetic_music"] as const;
const referenceSections = ["subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music"] as const;
type SectionName = (typeof baseSections)[number] | (typeof referenceSections)[number];
export const promptSections = (mode: VideoMode): readonly SectionName[] => (mode === "references" ? referenceSections : baseSections);
const shotSection = (mode: VideoMode): SectionName => (mode === "references" ? "detailed_description" : "integrated_multimodal_description");

const isDirected = (prompt: string) => /^(integrated_multimodal_description|detailed_description)\s*:/m.test(prompt);
const shotCount = (prompt: string) => Math.max(1, ...[...prompt.matchAll(/\[Shot (\d+)\]/g)].map((m) => Number(m[1])));
const shotTime = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${(seconds % 60).toFixed(3).padStart(6, "0")}`;

// The line that ties the pictures given to moments of the video. The app writes it, from what is picked.
const frameLine = /^(For the target video, at |How the reference pictures align with the target video).*\n+/;
export function withFrameLine(prompt: string, { mode, seconds }: VideoPlan): string {
  const rest = prompt.replace(frameLine, "").trim();
  if (!isDirected(rest)) return rest;
  const [end, shot] = [seconds.toFixed(2), shotCount(rest)];
  const line = mode === "first" || mode === "continue" ? "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced."
    : mode === "last" ? `How the reference pictures align with the target video \u2014 <Picture 1> (from [Shot ${shot}]) aligns with the ${end}-second mark of the target video.`
    : mode === "both" ? `How the reference pictures align with the target video \u2014 Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot ${shot}) aligns with the ${end}-second mark of the target video.`
    : "";
  return line ? `${line}\n\n${rest}` : rest;
}

// The outline to fill in by hand, around what is written already.
export function promptOutline(plan: VideoPlan, prompt = ""): string {
  const said = prompt.trim();
  if (isDirected(said)) return said;
  const scene = said || "(the look, the framing, who is there and what they do)";
  const pictures = Array.from({ length: Math.max(1, plan.references) }, (_, i) => i + 1);
  const text: Record<SectionName, string> = {
    integrated_multimodal_description: `[Shot 1] ${scene}`,
    subject_definitions: pictures.map((n) => `<Subject ${n}>: (who or what <Picture ${n}> shows).`).join(" "),
    summary: "[reference generation] (what happens, in a sentence or two).",
    retention_analysis: pictures.map((n) => `<Subject ${n}> (appears in [Shot 1]): fully_preserved - (what stays as in the picture).`).join(" "),
    detailed_description: `[Shot 1] ${scene}`,
    overall_soundscape: "(what is heard: voices, steps, wind, the room).",
    non_diegetic_music: "N/A",
  };
  return promptSections(plan.mode).map((name) => `${name}: ${text[name]}`).join("\n\n");
}

// Another shot at the end of the shots, starting halfway through what is left.
export function addShot(prompt: string, plan: VideoPlan): string {
  const outline = promptOutline(plan, prompt);
  const next = shotCount(outline) + 1;
  const last = Math.max(0, ...shotTimes(outline));
  const shot = ` [Shot ${next}] At ${shotTime(last + (plan.seconds - last) / 2)}, the camera cuts to (what it shows).`;
  const from = outline.indexOf(`${shotSection(plan.mode)}:`);
  const end = outline.slice(from).search(/\n+overall_soundscape\s*:/);
  return end < 0 ? outline + shot : outline.slice(0, from + end) + shot + outline.slice(from + end);
}
const shotTimes = (prompt: string) => [...prompt.matchAll(/\[Shot \d+\] At (\d+):(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]) * 60 + Number(m[2]));

// What a prompt lacks or gets wrong, in words for members; empty when it is fine.
export function promptProblems(prompt: string, plan: VideoPlan): string[] {
  const text = prompt.replace(frameLine, "").trim();
  if (!text) return [];
  if (!isDirected(text)) return ["It is plain text. The model follows director's notes better: write them with AI, or start from the outline."];
  const problems = promptSections(plan.mode).filter((name) => !new RegExp(`^${name}\\s*:`, "m").test(text)).map((name) => `The ${name} part is missing.`);
  if (/\((what|who|the look)[^)]*\)/.test(text)) problems.push("Parts of the outline in brackets are still to fill in.");
  const times = shotTimes(text);
  if (times.some((t) => t >= plan.seconds)) problems.push(`A shot starts after the video ends (${plan.seconds} seconds).`);
  if (times.some((t, i) => i > 0 && t <= times[i - 1]!)) problems.push("The shots' times are out of order.");
  if (times.length < shotCount(text) - 1) problems.push("Each shot after the first needs its time, like [Shot 2] At 00:03.500.");
  if (shotCount(text) > 1 + plan.seconds / 1.5) problems.push("That is many shots for so short a video.");
  const missing = plan.mode === "references" ? Array.from({ length: plan.references }, (_, i) => `<Picture ${i + 1}>`).filter((p) => !text.includes(p)) : [];
  if (missing.length) problems.push(`${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} never mentioned.`);
  return problems;
}

const modeNotes: Record<VideoMode, string> = {
  text: "The video starts from the text alone, so describe the look, the place and the people fully.",
  first: "The video starts at the picture given. Open the first shot with what the picture shows, then say what moves and changes. Don't contradict the picture.",
  last: "The video ends at the picture given. Lead up to it: the last thing described is what the picture shows.",
  both: "The video starts at the first picture and ends at the second. Use one shot, and describe a continuous, plausible way from one to the other.",
  references: "People, things or places are taken from the pictures given, in new scenes. Refer to them as <Picture 1>, <Picture 2> and so on, and to who or what they show as <Subject 1>, <Subject 2> and so on.",
  continue: "The video carries on another one, whose last moment it sees. The first second repeats that moment, so start in the same place, framing and light, in the middle of the movement, then go on to what comes next. Don't start with a cut.",
};

function writingRules(plan: VideoPlan): string {
  const references = plan.mode === "references";
  return [
    `You are a film director writing the prompt of a video model that makes picture and sound together. The video is ${plan.seconds} seconds long: describe as much as fits in that time, no more.`,
    modeNotes[plan.mode],
    `Give each shot its start in seconds (at; the first is 0) and its text. ${plan.seconds <= 5 ? "One or two shots" : "Two to four shots"} suit this length. The first shot's text opens with the visual style and the framing. A later shot's text opens like "The camera cuts to a close view of", and shows something new. Never say the same thing twice.`,
    "Say what can be seen and heard, in the order it happens, in the present tense: who and where, what they do, how light and things move. Give each camera move its kind, size and speed (a slow, small push in; a fast pan left; a static shot).",
    "Speakers are numbered: a woman with a low voice (S1) says <d>[English] The words.</d> Speech has to fit the time, about two words a second. For a voice from outside the picture, write that the voice says it in an off-screen voiceover and that lips stay closed. Text to be read in the picture goes in double quotes.",
    "The soundscape is one to four sentences on voices, effects and the room. The music is one to three sentences on what plays over the scene that nobody in it hears, or N/A.",
    references ? "Also give: subjects, each defined from its picture (\"<Subject 1>: the woman in <Picture 1>, with short grey hair and a red coat.\"); a summary that starts with \"[reference generation]\"; and for each subject what is kept, as \"<Subject 1> (appears in [Shot 1]): fully_preserved - her face, hair and coat.\", with fully_preserved, partially_preserved, attribute_transfer or weak_reference. Together the shots take 200 to 400 words." : "Together the shots take 80 to 250 words.",
    "Keep what the member asked for and add what a good shot needs without changing their idea. Write in English; spoken words stay in their language. Don't explain.",
  ].join("\n");
}

export interface WrittenShot { at: number; text: string }
type Written = Partial<Record<"soundscape" | "music" | "subjects" | "summary" | "kept", string>> & { shots?: WrittenShot[]; notes?: string[] };
// Lengths are limited, as small models can go on repeating themselves until their answer is cut off.
const text = (maxLength: number) => ({ type: "string", maxLength });
export const writtenSchema = (mode: VideoMode, review: boolean) => {
  const properties: Record<string, unknown> = {
    ...(review ? { notes: { type: "array", items: text(200), maxItems: 6 } } : {}),
    ...(mode === "references" ? { subjects: text(800), summary: text(500), kept: text(800) } : {}),
    shots: {
      type: "array", minItems: 1, maxItems: 4,
      items: { type: "object", additionalProperties: false, required: ["at", "text"], properties: { at: { type: "number" }, text: text(1200) } },
    },
    soundscape: text(500), music: text(300),
  };
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
};

// Text on one line, without sentences said before and a last one cut off by the length limit.
function tidy(value: string | undefined): string {
  const said: string[] = [];
  const sentences = (value ?? "").trim().replace(/\s+/g, " ").split(/(?<=[.!?]["')\]]*(?:<\/d>)?) /);
  const kept = sentences.map((s) => s.trim()).filter((s) => {
    const key = s.toLowerCase().replace(/[.!?]+$/, "");
    if (!key || said.some((earlier) => earlier === key || (!/[.!?"')\]>]$/.test(s) && earlier.startsWith(key)))) return false;
    said.push(key);
    return true;
  });
  return kept.join(" ");
}

// What a language model wrote, put together as the model wants it.
export function writtenPrompt(written: Written, { mode, seconds }: Pick<VideoPlan, "mode" | "seconds">): string {
  const line = (value: string, name: SectionName, none = "N/A") => `${name}: ${value.replace(new RegExp(`^${name}\\s*:\\s*`, "i"), "") || none}`;
  const shots = (written.shots ?? []).map((s) => ({ at: s.at, text: tidy(s.text).replace(/^(\[?Shot \d+\]?[:.]?\s*)?(At \d+:\d+(\.\d+)?,\s*)?/i, "") })).filter((s) => s.text);
  // Times out of order or past the end are spread evenly instead.
  const timed = shots.every((s, i) => i === 0 || (s.at > (i > 1 ? shots[i - 1]!.at : 0) && s.at < seconds));
  const told = shots.map((s, i) => {
    if (i === 0) return `[Shot 1] ${s.text}`;
    const cut = /^(the camera|the scene|we) /i.test(s.text) ? s.text[0]!.toLowerCase() + s.text.slice(1) : `the camera cuts to: ${s.text}`;
    return `[Shot ${i + 1}] At ${shotTime(timed ? s.at : (seconds * i) / shots.length)}, ${cut}`;
  }).join(" ");
  return [
    ...(mode === "references" ? [line(tidy(written.subjects), "subject_definitions"), line(tidy(written.summary), "summary"), line(tidy(written.kept), "retention_analysis")] : []),
    line(told, shotSection(mode)), line(tidy(written.soundscape), "overall_soundscape"), line(tidy(written.music), "non_diegetic_music"),
  ].join("\n\n");
}

export interface ForgeRequest {
  plan: VideoPlan;
  // What the member wants, in their own words; with `current`, what to change in it (or nothing: only a review).
  wish: string;
  current?: string;
  // The prompt of the video being carried on.
  before?: string;
  // Data URLs, for language models that see pictures, with what each one is.
  pictures?: { url: string; label: string }[];
}

export function forgeMessages({ plan, wish, current, before, pictures = [] }: ForgeRequest): LlmMessage[] {
  const ask = [
    before ? `The prompt of the video it carries on:\n${before.replace(frameLine, "")}` : "",
    current ? `The prompt to review:\n${current.replace(frameLine, "")}` : "",
    current ? "First give notes: what is unclear, missing, contradictory, or too much for the time, each in one short sentence (none when it is good). Then write the improved prompt." : "",
    wish ? `${current ? "What the member wants changed" : plan.mode === "continue" ? "What should happen next" : "What the member wants"}: ${wish}` : "",
    pictures.length ? `The pictures attached, in order: ${pictures.map((p) => p.label).join("; ")}.` : "",
  ].filter(Boolean).join("\n\n");
  const content: string | LlmPart[] = pictures.length ? [{ type: "text", text: ask }, ...pictures.map((p): LlmPart => ({ type: "image_url", image_url: { url: p.url } }))] : ask;
  return [{ role: "system", content: writingRules(plan) }, { role: "user", content }];
}
export type { Written };
