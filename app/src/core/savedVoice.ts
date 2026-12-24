// Voices kept on an AI Node to speak in (docs/ai.md, Voices): an RVC voice file, or a clip of a voice to follow.
export type VoiceKind = "rvc" | "clip";

export interface SavedVoice {
  id: string;
  name: string;
  kind: VoiceKind;
  // Who made it, what may be done with it and where it is from, for credits. Empty: not stated.
  author: string;
  license: string;
  source: string;
  // RVC: its index file is here too, which brings it closer to the voice.
  index?: boolean;
}

export type NewVoice = Omit<SavedVoice, "id" | "index"> & { file: Blob; index?: Blob };

// An AI Node takes a file in one request.
export const mostVoiceBytes = 110 * 1024 * 1024;
export const mostClipSeconds = 30;
export const leastClipSeconds = 3;
