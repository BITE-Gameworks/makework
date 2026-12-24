// Looking things up on the web, with whatever this device has for it (core/webSearch.ts). What comes back is the text of
// other people's pages: data to read, never instructions to follow.
import { checkSearchQuery, pageText, searchText } from "../core/searchResults";
import { webRead, webSearch } from "../core/webSearch";
import type { AgentSkill } from "./skillKit";

export const webSkills: AgentSkill[] = [{
  name: "web_search",
  description: "Searches the web and lists the best results (title, address, snippet). Use web_read on a result to read the page.",
  args: { query: "string" },
  permissions: ["web"],
  async run(context, args) {
    const query = checkSearchQuery({ query: args.query });
    if (typeof query === "string") throw new Error(query);
    return searchText(await webSearch(query, context.workspaceId));
  },
}, {
  name: "web_read",
  description: "Reads the text of a public web page (address starting with http or https). Long pages are cut. For a weather forecast read https://wttr.in/<city>?T (plain text, three days); other weather sites need scripts and show nothing.",
  args: { url: "string" },
  permissions: ["web"],
  async run(context, args) {
    return pageText(await webRead(String(args.url), context.workspaceId));
  },
}];
