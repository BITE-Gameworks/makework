// Reading stored files a view needs now, fetched from other members or nodes when they aren't on this device.
import type { ChannelFiles } from "../../types";

const mostWait = 30_000;
const step = 200;

// Asking for the content's URL fetches it from members who have it; it shows once it is here.
export async function readContent(files: ChannelFiles, url: string): Promise<Blob | null> {
  for (let waited = 0; waited < mostWait; waited += step) {
    const src = files.src(url);
    if (src) return (await fetch(src)).blob();
    await new Promise((done) => setTimeout(done, step));
  }
  return null;
}
