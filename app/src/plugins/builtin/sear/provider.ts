// Searches with SearXNG: the plugin's own on this computer when it's on, else a server the person set as an address in the
// plugin's settings.
import { typedAddress } from "../../../core/searchResults";
import { fromHere, searxngAddress, searxngReply, type SafeSearch } from "../../../core/searxng";
import type { PluginSetting, SearchProvider } from "../../types";

export const addressSetting: PluginSetting = {
  key: "address", type: "text", label: "Your SearXNG server", placeholder: "https://search.example.org",
  hint: "Asked when Sear doesn't run on this computer. Only needed without an AI Node that searches. Its settings.yml needs json under search.formats. In a browser, the server must also let other sites read it (CORS).",
};

const moderate: SafeSearch = 1;
// How much adult content the server on this computer leaves out. A server of the person's own decides that itself.
export function safeSearchOf(setting: (key: string) => unknown): SafeSearch {
  const safe = setting("safe");
  return safe === 0 || safe === 2 ? safe : moderate;
}

export const onThisComputer = "this computer";

export const searProvider: SearchProvider = {
  ready: (context) => !!context.server || !!typedAddress(context.setting("address")),
  async search(query, context, signal) {
    const ask = async (server: string, safe?: SafeSearch, headers?: Record<string, string>) =>
      searxngReply(await context.fetch(searxngAddress(server, query, safe), { headers: { Accept: "application/json", ...headers }, signal }));
    const own = typedAddress(context.setting("address"));
    if (!context.server) return ask(own);
    try {
      return { ...await ask(await context.server(), safeSearchOf(context.setting), fromHere), from: onThisComputer };
    } catch (e) {
      if (!own || signal?.aborted) throw e;
      return ask(own);
    }
  },
};
