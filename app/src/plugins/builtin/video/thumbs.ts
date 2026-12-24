// Small pictures of clips, for regions and the library. One clip is read at a time.
import { createSignal } from "solid-js";
import { makeCanvas } from "../canvas/makeCanvas";
import type { Footage } from "./compositor";
import type { Clip } from "./model";

export interface Strip { times: number[]; pictures: HTMLCanvasElement[] }
const height = 72;
const most = 60;
const everySeconds = 1;

export function createThumbs(footage: Footage) {
  const kept = new Map<string, () => Strip | undefined>();
  let queue = Promise.resolve();

  async function read(clip: Clip, count: number): Promise<Strip> {
    if (clip.kind === "image") {
      const image = await footage.image(clip);
      const picture = makeCanvas(Math.max(1, Math.round((image.width / image.height) * height)), height);
      picture.getContext("2d")!.drawImage(image, 0, 0, picture.width, picture.height);
      return { times: [0], pictures: [picture] };
    }
    const video = await footage.video(clip);
    const times = Array.from({ length: count }, (_, i) => ((i + 0.5) / count) * video.duration);
    const pictures: HTMLCanvasElement[] = [];
    for await (const frame of video.frames(times)) {
      const picture = makeCanvas(Math.max(1, Math.round((video.width / video.height) * height)), height);
      frame.draw(picture.getContext("2d")!, 0, 0, picture.width, picture.height);
      frame.close();
      pictures.push(picture);
    }
    return { times, pictures };
  }

  // Reactive; undefined until they are read. `one` is enough for a list.
  return (clip: Clip | undefined, one = false): Strip | undefined => {
    if (!clip || (clip.kind !== "video" && clip.kind !== "image") || !footage.here(clip)) return undefined;
    const count = one ? 1 : Math.max(1, Math.min(most, Math.ceil(clip.duration / everySeconds)));
    const key = `${footage.urlOf(clip)} ${count}`;
    let strip = kept.get(key);
    if (!strip) {
      const [found, setFound] = createSignal<Strip>();
      strip = found;
      kept.set(key, strip);
      queue = queue.then(async () => { setFound(await read({ ...clip }, count)); }).catch(() => {});
    }
    return strip();
  };
}
export type Thumbs = ReturnType<typeof createThumbs>;
