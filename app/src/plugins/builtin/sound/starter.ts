// A short beat to remix: drums, bass and chords made here, laid out on a timeline.
import { encodeWav } from "../media/wav";
import { trackColors } from "../media/colors";
import type { Sound } from "./data";
import { newTrack } from "./data";
import { regionColumns, tables, trackColumns } from "./model";

const rate = 22_050;
const bars = 4;

interface Groove {
  name: string; bpm: number;
  // Beats of a bar (0 to 4).
  kick: number[]; snare: number[]; hats: number[];
  // A root and its chord for each bar, in semitones from A2.
  chords: { root: number; notes: number[] }[];
  // Beats of a bar the bass plays on.
  bass: number[];
}
export const grooves: Groove[] = [
  { name: "Slow Sunday", bpm: 84, kick: [0, 1.75, 2.5], snare: [1, 3], hats: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], bass: [0, 1.5, 2.5],
    chords: [{ root: 0, notes: [12, 15, 19, 22] }, { root: 5, notes: [12, 15, 17, 21] }, { root: -4, notes: [8, 12, 15, 19] }, { root: -2, notes: [10, 14, 17, 21] }] },
  { name: "Night drive", bpm: 112, kick: [0, 1, 2, 3], snare: [1, 3], hats: [0.5, 1.5, 2.5, 3.5], bass: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
    chords: [{ root: 0, notes: [12, 15, 19] }, { root: -4, notes: [8, 12, 15] }, { root: 3, notes: [10, 15, 19] }, { root: -2, notes: [10, 14, 17] }] },
  { name: "First light", bpm: 98, kick: [0, 2, 2.75], snare: [1, 3], hats: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.25, 3.5], bass: [0, 2, 3.5],
    chords: [{ root: 3, notes: [15, 19, 22] }, { root: -2, notes: [14, 17, 22] }, { root: 0, notes: [12, 15, 19] }, { root: -4, notes: [12, 15, 20] }] },
];

type Fill = (seconds: number, index: number) => number;
function wave(seconds: number, fill: Fill): Float32Array<ArrayBuffer> {
  const out = Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => fill(i / rate, i));
  // The end fades, so no sound stops with a click.
  const fade = Math.min(200, out.length);
  for (let i = 0; i < fade; i++) out[out.length - 1 - i]! *= i / fade;
  return out;
}
const pitch = (semitones: number) => 110 * 2 ** (semitones / 12);
const sine = (frequency: number, t: number) => Math.sin(2 * Math.PI * frequency * t);
function noise() {
  let seed = 7;
  return () => ((seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647) * 2 - 1;
}

// Each part's sound, and where on the timeline it plays, in seconds.
export function beatParts(groove: Groove): { name: string; samples: Float32Array<ArrayBuffer>; gain: number; starts: number[] }[] {
  const beat = 60 / groove.bpm;
  const bar = beat * 4;
  const everyBar = (beats: number[]) => Array.from({ length: bars }, (_, b) => beats.map((at) => b * bar + at * beat)).flat();
  const eachBar = everyBar([0]);
  const hiss = noise();
  const rattle = noise();
  const hats = new Float32Array(Math.round(bar * rate));
  let before = 0;
  for (const at of groove.hats) for (let i = 0; i < rate * 0.07; i++) {
    const sample = hiss();
    const spot = Math.round(at * beat * rate) + i;
    if (spot < hats.length) hats[spot]! += (sample - before) * 0.4 * Math.exp(-i / rate * 60);
    before = sample;
  }
  const bassLine = wave(bar * bars, (t) => {
    const chord = groove.chords[Math.min(bars - 1, Math.floor(t / bar))]!;
    const inBar = (t % bar) / beat;
    const since = (inBar - (groove.bass.findLast((b) => b <= inBar + 1e-6) ?? 0)) * beat;
    const f = pitch(chord.root - 12);
    return (sine(f, t) + 0.35 * sine(f * 2, t) + 0.12 * sine(f * 3, t)) * 0.55 * Math.exp(-since * 2.5) * Math.min(1, since * 150);
  });
  const chords = wave(bar * bars, (t) => {
    const chord = groove.chords[Math.min(bars - 1, Math.floor(t / bar))]!;
    const since = t % bar;
    const swell = Math.min(1, since * 12) * Math.min(1, (bar - since) * 12) * (0.55 + 0.45 * Math.exp(-since * 1.5));
    return chord.notes.reduce((sum, n) => sum + sine(pitch(n) * 1.002, t) + sine(pitch(n) * 0.998, t) + 0.25 * sine(pitch(n) * 2, t), 0) / (chord.notes.length * 2.25) * 0.6 * swell;
  });
  return [
    { name: "Kick", gain: 1, starts: everyBar(groove.kick), samples: wave(0.32, (t) => 0.9 * Math.sin(2 * Math.PI * (48 * t + 5.5 * (1 - Math.exp(-t * 28)))) * Math.exp(-t * 11)) },
    { name: "Snare", gain: 0.7, starts: everyBar(groove.snare), samples: wave(0.22, (t) => 0.55 * rattle() * Math.exp(-t * 20) + 0.4 * sine(185, t) * Math.exp(-t * 26)) },
    { name: "Hats", gain: 0.45, starts: eachBar, samples: hats },
    { name: "Bass", gain: 0.75, starts: [0], samples: bassLine },
    { name: "Chords", gain: 0.5, starts: [0], samples: chords },
  ];
}

// Gives the new timeline's id, null when the user stopped it.
export async function addBeat(sound: Sound): Promise<number | null> {
  const groove = grooves[Math.floor(Math.random() * grooves.length)]!;
  const placed: { name: string; gain: number; starts: number[]; clipId: number; length: number }[] = [];
  for (const { name, samples, gain, starts } of beatParts(groove)) {
    const file = new File([encodeWav({ sampleRate: rate, numberOfChannels: 1, length: samples.length, getChannelData: () => samples })], `${groove.name} ${name.toLowerCase()}.wav`, { type: "audio/wav" });
    const length = samples.length / rate;
    const clipId = await sound.addClip(file, [], length);
    if (clipId === null) return null;
    placed.push({ name, gain, starts, clipId, length });
  }
  const [id] = await sound.act("Add a beat", "add", (d) => {
    const timeline = d.insert(tables.timelines, { name: groove.name, bpm: groove.bpm, gain: 1, effects: "[]" });
    for (const [i, part] of placed.entries()) {
      const track = d.insert(tables.tracks, { ...trackColumns({ ...newTrack(0, i), name: part.name, gain: part.gain, color: trackColors[i % trackColors.length]! }), timeline_id: timeline });
      for (const start of part.starts)
        d.insert(tables.regions, { ...regionColumns({ clipId: part.clipId, start, offset: 0, length: part.length, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [] }), timeline_id: timeline, track_id: track });
    }
  });
  return id ?? null;
}
