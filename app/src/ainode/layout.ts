// Where the AI Node keeps models in its data folder (docs/ai.md): all under models/, next to the programs that run
// them (llama.cpp/, sd.cpp/, audio.cpp/), so they are easy to find and move by hand.
import { mkdir, readdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";

export const modelFolders = (dir: string) => ({
  text: join(dir, "models", "text"),
  image: join(dir, "models", "image"),
  segment: join(dir, "models", "segment"),
  audio: join(dir, "models", "audio"),
  layers: join(dir, "models", "layers"),
});

const exists = (path: string) => stat(path).then(() => true, () => false);

// Moves models from where earlier versions kept them: language models straight in models/, image models in images/
// and Segment Anything in segment/. Model settings name files inside these folders, so they stay as they are.
export async function moveToModelFolders(dir: string): Promise<void> {
  const folders = modelFolders(dir);
  const models = join(dir, "models");
  if (await exists(models) && !await exists(folders.text)) {
    const old = (await readdir(models)).filter((name) => !["text", "image", "segment", "audio", "layers"].includes(name));
    await mkdir(folders.text, { recursive: true });
    for (const name of old) await rename(join(models, name), join(folders.text, name));
  }
  for (const [from, to] of [[join(dir, "images"), folders.image], [join(dir, "segment"), folders.segment]] as const) {
    if (!await exists(from) || await exists(to)) continue;
    await mkdir(models, { recursive: true });
    await rename(from, to);
  }
}
