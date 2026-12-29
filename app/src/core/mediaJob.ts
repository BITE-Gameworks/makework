// Work on an AI Node that takes minutes, a video or a sound (ainode/mediaJobs.ts): asked for, followed and fetched in
// requests of their own.
import { forAsker, type ImageServer, type OnImageProgress } from "./imageGen";
import { localFetch } from "./localFetch";
import { trimEnd } from "./text";

const followMs = 1000;
// A slow network now and then is no reason to give up on minutes of work.
const mostMisses = 20;

export class AskError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function ask<T>(server: ImageServer, path: string, options: { method?: string; body?: string; signal?: AbortSignal } = {}): Promise<T> {
  const base = trimEnd(server.baseUrl.trim(), "/");
  const response = await localFetch(`${base}${path}`, {
    ...options, headers: { "Content-Type": "application/json", ...(server.apiKey ? { Authorization: `Bearer ${server.apiKey}` } : {}) },
  });
  const data = await response.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!response.ok) throw new AskError(data?.error?.message ?? `The AI Node answered ${response.status}.`, response.status);
  return data as T;
}

// The models at `path`; none where the server isn't an AI Node, or is one from before them.
export async function listModels<T>(server: ImageServer, path: string): Promise<T[]> {
  const list = await ask<{ data?: T[] }>(server, path, { signal: AbortSignal.timeout(8000) }).catch((e) => {
    if (e instanceof AskError && [404, 405].includes(e.status)) return { data: [] };
    throw e;
  });
  return list.data ?? [];
}

export function dataUrlOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The file could not be read."));
    reader.readAsDataURL(blob);
  });
}

// A multiple of 3, so the parts join into one base64 text.
const base64Part = 3 * 8192;

export async function base64Of(blob: Blob): Promise<string> {
  // Nodes have no FileReader.
  if (typeof FileReader !== "undefined") return (await dataUrlOf(blob)).replace(/^[^,]*,/, "");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += base64Part) parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + base64Part))));
  return parts.join("");
}

export function blobOf(made: { mime_type: string; b64_json: string }): Blob {
  const text = atob(made.b64_json);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return new Blob([bytes], { type: made.mime_type });
}

type Job = { id: string; status: string; progress?: { stage?: string; share?: number | null } | null; error?: { message?: string } | null };

// Asks for a job at `path`, follows it to its end and gives what `fetchMade` gets from the job's own path. Stopping the
// signal stops the work.
export async function runMediaJob<T>(server: ImageServer, path: string, body: Record<string, unknown>, fetchMade: (jobPath: string) => Promise<T>,
  signal?: AbortSignal, onProgress?: OnImageProgress): Promise<T> {
  const { id } = await ask<Job>(server, forAsker(path, server.asker), { method: "POST", body: JSON.stringify(body), signal });
  const jobPath = `${path}/${id}`;
  try {
    let misses = 0;
    for (;;) {
      await new Promise((r) => setTimeout(r, followMs));
      signal?.throwIfAborted();
      const job = await ask<Job>(server, jobPath, { signal: AbortSignal.timeout(15_000) }).catch((e) => {
        if (e instanceof AskError || ++misses > mostMisses) throw e;
        return null;
      });
      signal?.throwIfAborted();
      if (!job) continue;
      misses = 0;
      if (job.status === "failed") throw new Error(job.error?.message ?? "The AI Node failed.");
      if (job.status === "completed") break;
      if (job.progress) onProgress?.({ stage: String(job.progress.stage ?? ""), share: job.progress.share ?? null });
    }
    return await fetchMade(jobPath);
  } finally {
    void ask(server, jobPath, { method: "DELETE" }).catch(() => {});
  }
}
