// What the adapters share. An adapter turns one platform's API into the same few calls. It only talks through `Api`, so
// the view (connecting) and the bot (sending) use the same code.
import type { Numbers } from "../numbers";
import type { ServiceInit, ServiceReply } from "../../../types";

export type Tokens = Record<string, string>;
export interface Api {
  request(url: string, init?: ServiceInit): Promise<ServiceReply>;
  tokens: Tokens;
  // Keeps tokens that changed (a refreshed sign-in).
  save(tokens: Tokens): Promise<void>;
  sleep(ms: number): Promise<void>;
  // Awaited right before the request that makes something public. A failure before it posted nothing for sure.
  posting(): Promise<void>;
}

export interface Upload { blob: Blob; name: string; mime: string; alt: string; width: number; height: number }
// `more`: the posts of a thread after the first.
export interface Outgoing { text: string; more?: string[]; title: string; media: Upload[]; privacy?: string; key: string }
export interface Sent { remoteId: string; url: string }
export interface Incoming { remoteId: string; kind: "mention" | "comment"; fromName: string; fromHandle: string; text: string; url: string; at: string; context: Record<string, unknown> }
export interface Measured { remoteId: string; url: string; likes: number | null; replies: number | null; shares: number | null; views: number | null; numbers?: Numbers; text?: string; at?: string }
type Counted = "likes" | "replies" | "shares" | "views";
export interface Insights {
  // `views` and the like: only what that day added.
  days: { day: string; counts?: Partial<Record<Counted, number>>; numbers: Numbers }[];
  audience: { kind: string; parts: Record<string, number> }[];
  posts: { remoteId: string; url: string; counts?: Partial<Record<Counted, number>>; numbers: Numbers }[];
}
export interface Profile { remoteId: string; handle: string; name: string; url: string; followers: number | null; maxText?: number; privacy?: string[]; videos?: boolean }

export interface Adapter {
  profile(api: Api): Promise<Profile>;
  publish?(api: Api, post: Outgoing): Promise<Sent>;
  // What came in, newest first; `since` is the newest remote id kept so far.
  inbox?(api: Api, self: { remoteId: string; handle: string }, since: string | null): Promise<Incoming[]>;
  reply?(api: Api, message: { remoteId: string; context: Record<string, unknown> }, text: string, key: string): Promise<Sent>;
  // The posts asked for, and other recent ones of the account (with their text and time) where that costs nothing more.
  measure?(api: Api, self: { remoteId: string }, posts: { remoteId: string; url: string }[]): Promise<Measured[]>;
  // The platform's own analytics for its owner. `first`: nothing was read yet, so it goes further back.
  insights?(api: Api, self: { remoteId: string }, first: boolean): Promise<Insights>;
}

// `definite`: the platform refused, so nothing was posted. Otherwise it may have been.
export class ServiceError extends Error {
  constructor(message: string, readonly status: number, readonly definite: boolean) {
    super(message);
  }
}

// deno-lint-ignore no-explicit-any
export type Json = any; // eslint-disable-line

export function parsed(reply: ServiceReply): Json {
  try {
    return JSON.parse(reply.body);
  } catch {
    return {};
  }
}

export function problemOf(reply: ServiceReply): string {
  const body = parsed(reply);
  const said = [body?.error?.message, body?.detail, body?.error_description, body?.message, body?.errors?.[0]?.message, body?.error].find((m) => typeof m === "string" && m && m !== "ok");
  if (reply.status === 429) return "The platform asks to slow down. Try again later.";
  return said ? String(said).slice(0, 300) : `The platform answered with an error (${reply.status}).`;
}

export function check(reply: ServiceReply): Json {
  if (reply.status < 200 || reply.status >= 300) throw new ServiceError(problemOf(reply), reply.status, reply.status >= 400 && reply.status < 500 && reply.status !== 408);
  return parsed(reply);
}

// Whole days as YYYY-MM-DD, `ago` days back.
export const dayAgo = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
export const query = (values: Record<string, string | number>) => new URLSearchParams(Object.entries(values).map(([k, v]) => [k, String(v)])).toString();
export const jsonInit = (method: string, headers: Record<string, string>, body: unknown): ServiceInit =>
  ({ method, headers: { ...headers, "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify(body) });
export const formInit = (values: Record<string, string>, headers: Record<string, string> = {}): ServiceInit =>
  ({ method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, body: query(values) });
// Posts a thread: `next` answers the post before it. Once the first is out, nothing may start over by itself.
export async function chain<T extends Sent>(first: T, more: string[] | undefined, next: (before: T, text: string, index: number) => Promise<T>): Promise<Sent> {
  let before = first;
  for (const [i, text] of (more ?? []).entries()) {
    try {
      before = await next(before, text, i + 1);
    } catch (e) {
      throw new ServiceError(`Only the first ${i + 1} of ${more!.length + 1} posts of the thread are out (${first.url}). ${e instanceof Error ? e.message : ""}`.trim(), e instanceof ServiceError ? e.status : 0, false);
    }
  }
  return { remoteId: first.remoteId, url: first.url };
}
export const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

export async function multipart(fields: Record<string, string | { blob: Blob; name: string }>, headers: Record<string, string>): Promise<ServiceInit> {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) typeof value === "string" ? form.append(key, value) : form.append(key, value.blob, value.name);
  const encoded = new Response(form);
  return { method: "POST", headers: { ...headers, "Content-Type": encoded.headers.get("content-type")! }, body: new Uint8Array(await encoded.arrayBuffer()) };
}

const refreshAheadMs = 5 * 60_000;
export const expiry = (seconds: unknown) => String(Date.now() + (Number(seconds) || 3600) * 1000);

// The access token, refreshed when it runs out soon. `refresh` answers with the tokens to change.
export async function access(api: Api, refresh: (tokens: Tokens) => Promise<Tokens>): Promise<string> {
  if (!(Number(api.tokens.expires) > Date.now() + refreshAheadMs)) {
    let changed: Tokens;
    try {
      changed = await refresh(api.tokens);
    } catch (e) {
      if (e instanceof ServiceError && (e.status === 400 || e.status === 401)) throw new ServiceError("The sign-in ran out. Connect the account again.", 401, true);
      throw e;
    }
    api.tokens = { ...api.tokens, ...changed };
    await api.save(api.tokens);
  }
  return api.tokens.access;
}
