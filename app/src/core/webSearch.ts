// Web search for agents and views (docs/ai.md, Web search). The first way that works answers: search plugins set up on
// this device, AI Nodes with web search on (its own, then shared ones and nodes), then the desktop app's own lookup.
// In a search plugin's own view only that plugin and AI Nodes do: whoever opens it chose what to search with.
import { ShownError } from "../api/client";
import { pluginSecret, pluginSetting, declaredSettings } from "../plugins/settings";
import { searchProviders } from "../plugins/registry";
import type { ChannelSearch, SearchContext } from "../plugins/types";
import { bridged, desktop } from "./desktop";
import { searchServerAddress, searchServerOf } from "./searchHere";
import { readSearchReply, readWebPage, typedAddress, type SearchQuery, type SearchReply, type WebPageText } from "./searchResults";

interface Way {
  name: string;
  // `from`: what answered, when the name doesn't say it all.
  search(query: SearchQuery, signal?: AbortSignal): Promise<SearchReply & { from?: string }>;
  // `long`: as much of the page as there is, up to 60,000 characters. Only plugins and the desktop app have more to give.
  read?(url: string, signal?: AbortSignal, long?: boolean): Promise<WebPageText>;
}

const searches = "search the web";
// One that hangs gives way to the next.
const wayMs = 30_000;

const originOf = (address: unknown): string | null => {
  const url = typedAddress(address);
  return url ? new URL(url).origin : null;
};

// `server`: where the plugin's own server on this computer answers.
async function fetchFor(pluginId: string, server: string, url: string, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response> {
  const set = declaredSettings(pluginId).filter((s) => s.type === "text").map((s) => pluginSetting(pluginId, s.key));
  const origin = originOf(url);
  if (!origin || ![server, ...set].map(originOf).includes(origin)) throw new Error("Only servers set as an address in the plugin's settings can be asked.");
  const { headers, signal } = init;
  // The desktop app's requests to MCP servers go to any http(s) address, without a browser's limits on reading other sites.
  const relay = desktop?.mcp;
  if (!relay) return fetch(url, { headers, signal });
  signal?.throwIfAborted();
  const id = crypto.randomUUID();
  const stop = () => void relay.stopFetch(id);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const { status, type, body } = await bridged(relay.fetch(id, url, { method: "GET", headers }));
    return new Response(status === 204 ? null : body, { status, headers: { "Content-Type": type } });
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}

async function contextOf(pluginId: string): Promise<SearchContext> {
  const start = await searchServerAddress(pluginId);
  let server = "";
  return {
    setting: (key) => pluginSetting(pluginId, key),
    secret: (key) => pluginSecret(pluginId, key),
    fetch: (url, init) => fetchFor(pluginId, server, url, init),
    ...(start ? { server: async () => (server = await start()) } : {}),
  };
}

async function pluginWays(only?: string): Promise<Way[]> {
  const providers = searchProviders().filter(({ plugin }) => !only || plugin.id === only);
  const ways = await Promise.all(providers.map(async ({ plugin, provider }): Promise<Way[]> => {
    const context = await contextOf(plugin.id);
    if (!provider.ready(context)) return [];
    return [{
      name: plugin.name,
      search: async (query, signal) => {
        const found = await provider.search(query, context, signal);
        return { ...readSearchReply(found), ...(typeof found.from === "string" ? { from: found.from } : {}) };
      },
      ...(provider.read ? { read: async (url: string, signal?: AbortSignal, long?: boolean) => readWebPage(await provider.read!(url, context, signal), long) } : {}),
    }];
  }));
  return ways.flat();
}

// It reads search sites' own pages: no filters and one page of results.
function desktopWays(): Way[] {
  const web = desktop?.web;
  if (!web) return [];
  return [{
    name: "this app",
    search: async (query) => readSearchReply({ results: query.page ? [] : await bridged(web.search(query.query)) }),
    read: async (url, _signal, long) => readWebPage(await bridged(web.read(url, long)), long),
  }];
}

interface Asker {
  // AI Nodes cut a page short, so for a long one the desktop app comes before them.
  long?: boolean;
  workspaceId?: string;
  // The search plugin whose own view asks.
  plugin?: { id: string; name: string };
  signal?: AbortSignal;
}

function howToSet(what: string, plugin: Asker["plugin"]): string {
  if (what !== searches) return " or use the desktop app";
  if (!plugin) return ", set up a search plugin, or use the desktop app";
  return desktop?.searchServer ? `, or run ${plugin.name} on this computer (Settings > Plugins)` : `, or set the server ${plugin.name} asks (Settings > Plugins)`;
}

// The ways to search, group by group: a later one is only looked for when it's needed.
function waysFor({ workspaceId, plugin, long }: Asker): (() => Promise<Way[]>)[] {
  const nodes = async () => (await import("./ai")).aiSearchSources(workspaceId), here = async () => (plugin ? [] : desktopWays());
  return [() => pluginWays(plugin?.id), ...(long ? [here, nodes] : [nodes, here])];
}

async function firstThatWorks<T>(what: string, asker: Asker, ask: (way: Way, signal: AbortSignal) => Promise<T> | undefined): Promise<{ answer: T; from: string }> {
  const { plugin, signal } = asker;
  let failed: unknown = null;
  for (const group of waysFor(asker)) {
    for (const way of await group()) {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(wayMs);
      const asked = ask(way, signal ? AbortSignal.any([signal, timeout]) : timeout);
      if (!asked) continue;
      try {
        return { answer: await asked, from: way.name };
      } catch (e) {
        if (signal?.aborted) throw e;
        failed = e;
      }
    }
  }
  if (failed) throw failed;
  throw new ShownError(`Nothing here can ${what}. Turn on Web search on an AI Node (Settings > AI)${howToSet(what, plugin)}.`);
}

async function search(query: SearchQuery, asker: Asker): Promise<SearchReply & { from: string }> {
  const { answer, from } = await firstThatWorks(searches, asker, (way, stop) => way.search(query, stop));
  return { ...answer, from: answer.from ?? from };
}

export const webSearch = (query: SearchQuery, workspaceId?: string, signal?: AbortSignal) => search(query, { workspaceId, signal });

// `long`: for what looks for a part of the page itself, more than fits into an answer to a model.
export async function webRead(url: string, workspaceId?: string, signal?: AbortSignal, long = false): Promise<WebPageText> {
  return (await firstThatWorks("read web pages", { workspaceId, signal, long }, (way, stop) => way.read?.(url, stop, long))).answer;
}

export function channelSearch(workspaceId: string, pluginId: string): ChannelSearch {
  const own = () => searchProviders().find(({ plugin }) => plugin.id === pluginId)?.plugin;
  const plugin = own();
  return {
    find: (query, signal) => search(query, { workspaceId, signal, plugin: own() }),
    read: (url, signal) => webRead(url, workspaceId, signal),
    async ready() {
      for (const group of waysFor({ workspaceId, plugin: own() })) if ((await group()).length) return true;
      return false;
    },
    server: plugin && searchServerOf(plugin),
  };
}
