// The files of models this device runs itself (Segment Anything, cut-outs, speech to text), kept in the Cache API: one
// cache for each model, so removing one leaves the others whole.
import { localFetch } from "../localFetch";
import type { SamFile } from "../segment";

export const modelCaches = { segment: "mw-segment-anything", cutout: "mw-cutout", speech: "mw-speech" } as const;

async function fetchChecked(f: SamFile, onBytes: (n: number) => void, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const response = await localFetch(f.url, { signal });
  if (!response.ok || !response.body) throw new Error(`Could not download ${f.name} (${response.status}).`);
  const reader = response.body.getReader();
  const out = new Uint8Array(f.size);
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > out.length) throw new Error(`${f.name} is larger than expected.`);
    out.set(value, at);
    at += value.length;
    onBytes(value.length);
  }
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", out))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (at !== f.size || hash !== f.sha256) throw new Error(`${f.name} is damaged. Try again.`);
  return out;
}

async function kept(url: string): Promise<Response | undefined> {
  for (const name of Object.values(modelCaches)) {
    const hit = await (await caches.open(name)).match(url);
    if (hit) return hit;
  }
}

// Puts files in a model's cache, copying those another model has (they share the runtime); `onProgress` gets 0..1.
export async function downloadFiles(cacheName: string, files: SamFile[], onProgress: (share: number) => void, signal: AbortSignal): Promise<void> {
  const cache = await caches.open(cacheName);
  const total = files.reduce((sum, f) => sum + f.size, 0);
  let done = 0;
  for (const f of files) {
    if (!(await cache.match(f.url))) {
      const have = await kept(f.url);
      if (!have) {
        await cache.put(f.url, new Response(await fetchChecked(f, (n) => onProgress((done += n) / total), signal)));
        continue;
      }
      await cache.put(f.url, have);
    }
    onProgress((done += f.size) / total);
  }
}

export async function readFile(f: SamFile, missing: string): Promise<Uint8Array<ArrayBuffer>> {
  const hit = await kept(f.url);
  if (!hit) throw new Error(missing);
  return new Uint8Array(await hit.arrayBuffer());
}

type Adapter = { features: { has(name: string): boolean }; info?: { architecture: string } };
// This device's graphics card as the browser offers it, null without one.
export const graphicsAdapter = async (): Promise<Adapter | null> =>
  await (navigator as Navigator & { gpu?: { requestAdapter(): Promise<Adapter | null> } }).gpu?.requestAdapter().catch(() => null) ?? null;
