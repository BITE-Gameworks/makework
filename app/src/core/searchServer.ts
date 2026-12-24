// Asking an AI Node to search the web, read a page or open one (docs/ai.md, Web search and Web pages): from this app, and
// from what shares one with a workspace (ai/serve.ts).
import { ShownError } from "../api/client";
import { localFetch } from "./localFetch";
import { readPageAnswer, type PageAnswer, type PageAsk } from "./pageStream";
import { readSearchReply, readWebPage, type SearchQuery, type SearchReply, type WebPageText } from "./searchResults";
import { trimEnd } from "./text";

export interface SearchServer { baseUrl: string; apiKey?: string }

// An AI Node gives its own searches 20 seconds.
const answerMs = 30_000;
// Asked along with a node's models, which members wait 5 seconds for (p2p/nodeAi.ts).
const statusMs = 3000;

async function ask(server: SearchServer, path: string, body?: unknown, signal?: AbortSignal, timeoutMs = answerMs): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  return localFetch(`${trimEnd(server.baseUrl.trim(), "/")}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(server.apiKey ? { Authorization: `Bearer ${server.apiKey}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

async function answerOf(response: Response): Promise<unknown> {
  const data = await response.json().catch(() => null) as { error?: { message?: unknown } } | null;
  if (response.ok) return data;
  const message = data?.error?.message;
  throw new ShownError(typeof message === "string" ? message : `The AI Node answered ${response.status}.`);
}

// What it does now: nothing of it on other model servers and older AI Nodes. `sharedPages`: it opens pages for members who
// aren't its owner too.
export interface WebOffers { search: boolean; pages: boolean; sharedPages: boolean }
export const noWebOffers: WebOffers = { search: false, pages: false, sharedPages: false };

export async function webOffers(server: SearchServer): Promise<WebOffers> {
  const response = await ask(server, "/v1/search/status", undefined, undefined, statusMs);
  if (!response.ok) return noWebOffers;
  const status = await response.json().catch(() => null) as { offered?: unknown; pages?: unknown; sharedPages?: unknown } | null;
  return { search: status?.offered === true, pages: status?.pages === true, sharedPages: status?.sharedPages === true };
}

// `others`: for a member who isn't the AI Node's owner.
export async function serverPage(server: SearchServer, asked: PageAsk, others: boolean, signal?: AbortSignal): Promise<PageAnswer> {
  return readPageAnswer(await answerOf(await ask(server, "/v1/page", { ask: asked, ...(others ? { others } : {}) }, signal)));
}

export async function serverSearch(server: SearchServer, query: SearchQuery, signal?: AbortSignal): Promise<SearchReply> {
  const { query: q, page, ...rest } = query;
  const params = new URLSearchParams({ q, ...(page ? { page: String(page) } : {}), ...rest });
  return readSearchReply(await answerOf(await ask(server, `/v1/search?${params}`, undefined, signal)));
}

export async function serverRead(server: SearchServer, url: string, signal?: AbortSignal): Promise<WebPageText> {
  return readWebPage(await answerOf(await ask(server, "/v1/read", { url }, signal)));
}
