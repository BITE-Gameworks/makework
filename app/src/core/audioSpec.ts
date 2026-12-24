import type { VoiceKind } from "./savedVoice";

// What an audio model makes and changes (docs/ai.md, Audio models), as an AI Node tells the app. Another audio model
// needs only its own AudioSpec (ainode/audioModels.ts).
export type AudioKind = "music" | "effect" | "speech" | "voice" | "split";
// Ways to change a sound: a new style over the same tune, a part made anew, more after its end, or another instrument.
export type AudioEdit = "restyle" | "redo" | "extend" | "layer";
// `revoice`: a recording said by another voice, with its timing and feeling.
export type AudioAction = "make" | "split" | "revoice" | AudioEdit;

export interface AudioSpec {
  kind: AudioKind;
  edits: AudioEdit[];
  // The usual length, and the longest it makes or takes. Speech is as long as its text.
  seconds: number;
  mostSeconds: number;
  // The sample rate a sound to change is sent at.
  rate: number;
  lyrics?: boolean;
  negatives?: boolean;
  // It takes a tempo and a key.
  meter?: boolean;
  // Speech: voices to pick, or one described in words.
  voices?: string[];
  describesVoice?: boolean;
  languages?: string[];
  // The kind of saved voice it speaks in (core/savedVoice.ts). With languages it also reads text.
  savedVoice?: VoiceKind;
  // What a split gives.
  stems?: string[];
  // Runs only with the steps it was made for.
  fixedSteps?: boolean;
  steps?: number;
  // What to know before using it.
  note?: string;
}

export const audioKinds: { value: AudioKind; label: string }[] = [
  { value: "music", label: "Music" }, { value: "effect", label: "Sound effects" }, { value: "speech", label: "Speech" }, { value: "voice", label: "Changing voices" }, { value: "split", label: "Splitting into stems" },
];

export const audioActions = (spec: AudioSpec): AudioAction[] => (spec.kind === "split" ? ["split"] : spec.kind === "voice" ? ["revoice", ...(spec.languages ? ["make" as const] : [])] : ["make", ...spec.edits]);

export const audioLayers = ["vocals", "backing vocals", "drums", "bass", "guitar", "keyboard", "percussion", "strings", "synth", "brass", "woodwinds"] as const;
export const shortestRedo = 1;
