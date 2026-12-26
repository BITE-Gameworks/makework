// What a downloaded model file is, read from its start: sites and repos often file image models as text ones, and
// LoRAs as whole models.
import { open } from "node:fs/promises";
import { ggufArchitecture } from "./gguf";

// Architectures of GGUF files that make pictures or videos, as their converters write them.
const imageArchitectures = new Set(["qwen_image", "flux", "flux2", "sd1", "sd2", "sdxl", "sd3", "z_image", "lumina2", "chroma", "aura", "auraflow", "hidream",
  "cosmos", "hunyuan-dit", "hyvid", "hunyuan_video", "ltxv", "wan", "kandinsky5", "pixart", "minimax_h3", "pig"]);
export const isImageArchitecture = (architecture: string | null | undefined) => !!architecture && imageArchitectures.has(architecture.toLowerCase());

async function startOf(path: string, length: number, from = 0): Promise<Uint8Array> {
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(new Uint8Array(length), 0, length, from);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

export const isImageGguf = async (path: string) => /\.gguf$/i.test(path) && isImageArchitecture(ggufArchitecture(await startOf(path, 1024 * 1024)));

const largestHeader = 64 * 1024 * 1024;
const loraTensor = /lora|\.alpha$|\.(hada|lokr|oft)_|dora_scale/i;
// Whether tensors with these names are a LoRA's: it has nothing but changes to another model's.
export const loraNames = (names: string[]) => names.length > 0 && names.every((n) => loraTensor.test(n));

// The tensors in a safetensors file by name; none when it isn't one.
async function tensors(path: string): Promise<Record<string, { dtype?: string }>> {
  if (!/\.safetensors$/i.test(path)) return {};
  const size = await startOf(path, 8);
  if (size.length < 8) return {};
  const length = Number(new DataView(size.buffer, size.byteOffset, 8).getBigUint64(0, true));
  if (!length || length > largestHeader) return {};
  try {
    const header = JSON.parse(new TextDecoder().decode(await startOf(path, length, 8))) as Record<string, { dtype?: string }>;
    delete header.__metadata__;
    return header;
  } catch {
    return {};
  }
}
const tensorNames = async (path: string) => Object.keys(await tensors(path));

export const isLoraFile = async (path: string) => loraNames(await tensorNames(path));
// Whether a file said to be a LoRA is one; some also hold whole changed layers.
export const hasLora = async (path: string) => (await tensorNames(path)).some((n) => loraTensor.test(n));
// Whether a file holds weights in FP8 (8-bit floats).
export const isFp8File = async (path: string) => Object.values(await tensors(path)).some((t) => t.dtype?.startsWith("F8_"));
