// The audio models the AI Node offers (docs/ai.md, Audio models), as single files in audio.cpp's own repo. They are a
// fixed list, not a search: audio.cpp needs its own conversion of each model, and each kind is asked in its own way.
import type { AudioSpec } from "../core/audioSpec";

const mb = 1e6;
export const audioRepo = "audio-cpp/audio.cpp-gguf";
export const audioRevision = "11e3c47bb075d56ca5ecce2a71efd10a912188a9";

export interface AudioModelEntry {
  id: string;
  name: string;
  about: string;
  // As audio.cpp names them.
  family: string;
  task: string;
  // The task for reading text, where one file does both.
  readTask?: string;
  // Path in the repo.
  file: string;
  size: number;
  sha256: string;
  // Memory beside its weights while it works.
  work: number;
  license: string;
  page: string;
  spec: AudioSpec;
}

const languages = ["en", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "ru"];
// Japanese is left out: it reads kana only.
const clipLanguages = ["en", "de", "fr", "es", "it", "pt", "nl", "pl", "da", "sv", "no", "fi", "el", "tr", "ar", "hi", "ko", "zh", "ms", "sw"];
const songs: Omit<AudioSpec, "edits"> = { kind: "music", seconds: 60, mostSeconds: 240, rate: 48000, lyrics: true, meter: true, languages };
const ace = { family: "ace_step", task: "gen", license: "MIT", page: "https://huggingface.co/ACE-Step/Ace-Step1.5" };
const turbo: AudioSpec = { ...songs, edits: ["restyle", "redo", "extend"], fixedSteps: true, steps: 8 };
const base: AudioSpec = { ...songs, edits: ["restyle", "redo", "extend", "layer"], negatives: true, steps: 50 };
const effect: AudioSpec = { kind: "effect", edits: [], seconds: 5, mostSeconds: 30, rate: 48000, negatives: true, steps: 100, note: "It understands English and Chinese." };
const moss = { family: "moss_soundeffect", task: "gen", license: "Apache-2.0", page: "https://huggingface.co/OpenMOSS-Team/MOSS-SoundEffect-v2.0" };
const speech: AudioSpec = { kind: "speech", edits: [], seconds: 0, mostSeconds: 0, rate: 24000, languages };
const qwen = { family: "qwen3_tts", task: "tts", license: "Apache-2.0" };
const demucs = { task: "sep", license: "MIT", page: "https://github.com/facebookresearch/demucs" };
const voice: AudioSpec = { kind: "voice", edits: [], seconds: 0, mostSeconds: 300, rate: 48000 };
// Every stem comes back whole: longer songs make an answer too large to hold.
const split: AudioSpec = { kind: "split", edits: [], seconds: 0, mostSeconds: 300, rate: 44100 };

export const audioModels: AudioModelEntry[] = [
  { ...ace, id: "ace-step-1.5-turbo", name: "ACE-Step 1.5 Turbo", about: "Songs and music from a description, with or without lyrics, in 8 steps.",
    file: "ACE-Step1.5-GGUF/turbo/ace-step-1.5-turbo-bf16.gguf", size: 10090 * mb, work: 2500 * mb,
    sha256: "7aa8cc911bb7e47647bba619cf25afc22a42e35c568a102cd9a3b28a54b94013", spec: turbo },
  { ...ace, id: "ace-step-1.5-turbo-q8", name: "ACE-Step 1.5 Turbo (Q8)", about: "The same for cards with less memory. It follows the description less well.",
    file: "ACE-Step1.5-GGUF/turbo/ace-step-1.5-turbo-q8_0.gguf", size: 6185 * mb, work: 2000 * mb,
    sha256: "1f0015f81c10a1182531e6207c7aeaa060b8cad3470a2f88daa3cb74ed636e63", spec: turbo },
  { ...ace, id: "ace-step-1.5-base", name: "ACE-Step 1.5 Base", about: "Music as well, slower, and it adds instruments to a song.",
    file: "ACE-Step1.5-GGUF/base/ace-step-1.5-base-bf16.gguf", size: 10090 * mb, work: 2500 * mb,
    sha256: "d5bb61554bd8669ba5498054422e7a771414257d77acc47b3953e5da8c98836f", spec: base },
  { ...moss, id: "moss-soundeffect-v2-q8", name: "MOSS-SoundEffect 2 (Q8)", about: "Sound effects and ambience up to 30 seconds.",
    file: "MOSS-SoundEffect-v2-GGUF/moss-soundeffect-v2-q8_0.gguf", size: 4001 * mb, work: 2000 * mb,
    sha256: "99feab80176e5fdd178aa005fa5e4079f8f6a8c45e576b8c4b48f26981ce63a1", spec: effect },
  { ...moss, id: "moss-soundeffect-v2", name: "MOSS-SoundEffect 2", about: "The same at full precision.",
    file: "MOSS-SoundEffect-v2-GGUF/moss-soundeffect-v2-bf16.gguf", size: 6628 * mb, work: 2000 * mb,
    sha256: "28804478da9867f70ba85385580e597d2279ee4550aff0624d0032dd28dfa706", spec: effect },
  { ...qwen, id: "qwen3-tts-voices", name: "Qwen3 TTS Voices", about: "Speech in ten languages with nine voices, said the way you describe.",
    file: "Qwen3-TTS-12Hz-1.7B-CustomVoice-GGUF/qwen3-tts-12hz-1.7b-customvoice-q8_0.gguf", size: 2817 * mb, work: 1500 * mb,
    sha256: "c8ac3f94b6e73f137c0e7ecc9270bc8faec7a476ff799b87e48844d1d0987ac3", page: "https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice",
    spec: { ...speech, voices: ["ryan", "aiden", "serena", "vivian", "dylan", "eric", "ono_anna", "sohee", "uncle_fu"] } },
  { ...qwen, id: "qwen3-tts-voice-design", name: "Qwen3 TTS Voice Design", about: "Speech in ten languages with a voice made from your description.",
    file: "Qwen3-TTS-12Hz-1.7B-VoiceDesign-GGUF/qwen3-tts-12hz-1.7b-voicedesign-q8_0.gguf", size: 2817 * mb, work: 1500 * mb,
    sha256: "b86e03d1d2077bbaed157ab7a7fc646c3e309e69afa52c5e1c86b622b4715057", page: "https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign",
    spec: { ...speech, describesVoice: true } },
  { ...demucs, id: "htdemucs", name: "HTDemucs", family: "htdemucs", about: "Splits a song into vocals, drums, bass and the rest.",
    file: "HTDemucs-GGUF/htdemucs-f16.gguf", size: 84 * mb, work: 1500 * mb,
    sha256: "f8c54ba35df95aafea7881eac214b58ec18a73cbcb6ff5a90f4b762631a286b6", spec: { ...split, stems: ["vocals", "drums", "bass", "other"] } },
  { ...demucs, id: "htdemucs-6", name: "HTDemucs, 6 stems", family: "htdemucs_6stems", about: "Also takes out guitar and piano, a little less cleanly.",
    file: "HTDemucs-6stems-GGUF/htdemucs-6stems-f16.gguf", size: 55 * mb, work: 1500 * mb,
    sha256: "1db9bd58af6995d8caab209c99f5a284212e5bd0654fbfd7e50ce1d5ac140ba9", spec: { ...split, stems: ["vocals", "drums", "bass", "guitar", "piano", "other"] } },
  { id: "rvc", name: "RVC", family: "rvc", task: "vc", about: "Says a recording in another voice, from the RVC voice files people share.",
    file: "RVC-GGUF/rvc-f16.gguf", size: 1260187648, work: 1500 * mb, license: "MIT", page: "https://huggingface.co/lj1995/VoiceConversionWebUI",
    sha256: "09bd8f233e7ae82697826513c94d754c3904e58e30ad503b83437defccf99a72", spec: { ...voice, savedVoice: "rvc" } },
  { id: "chatterbox-q8", name: "Chatterbox (Q8)", family: "chatterbox", task: "vc", readTask: "clon", about: "Follows a voice from a short clip: says a recording in it, or reads text.",
    file: "Chatterbox-GGUF/chatterbox-q8_0.gguf", size: 2088399204, work: 2000 * mb, license: "MIT", page: "https://huggingface.co/ResembleAI/chatterbox",
    sha256: "45d71d8d248ba831014813bbbbba74c7d786dd9447c02090fe05c44344f69453", spec: { ...voice, rate: 24000, savedVoice: "clip", languages: clipLanguages } },
];

export const audioModel = (id: string) => audioModels.find((m) => m.id === id);
