// Icons from Iconify, for agents to put into design and diagram channels.
import { searchIcons } from "../ui/iconify";
import type { AgentSkill } from "./skillKit";

const mostIcons = 48;

export const iconSkills: AgentSkill[] = [{
  name: "icons_search",
  description: "Searches free icons on Iconify and lists them by name (set:icon) with each set's license. Add one with design_add_icon or "
    + "diagram_add_icon by its name. set: only this icon set, such as lucide, ph, tabler, mdi, game-icons or logos (empty for all).",
  args: { query: "string", set: "string" },
  permissions: ["web"], lookup: true,
  async run(_context, args) {
    const query = String(args.query ?? "").trim();
    if (!query) throw new Error("Say what the icon should show in query.");
    const { icons, sets } = await searchIcons(query, String(args.set ?? "").trim(), mostIcons);
    if (!icons.length) return `No icons found for "${query}".`;
    const bySet = new Map<string, string[]>();
    for (const name of icons) {
      const set = name.split(":")[0]!;
      bySet.set(set, [...(bySet.get(set) ?? []), name]);
    }
    return [...bySet].map(([set, names]) => `- ${sets[set]?.name ?? set} (${sets[set]?.license ?? "license: see iconify.design"}): ${names.join(", ")}`).join("\n");
  },
}];
