import { expect, it, vi } from "vitest";
import { iconSkills } from "../../src/agents/skillsIcons";
import type { BotContext } from "../../src/plugins/types";
import { designPictureSkills } from "../../src/plugins/builtin/design/agentSkills";

it("finds icons with their set's license and adds one to a design", async () => {
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.includes("/search?")
    ? { icons: ["lucide:sword", "mdi:sword"], collections: { lucide: { name: "Lucide", license: { title: "ISC" } } } }
    : { width: 24, height: 12, icons: { sword: { body: '<path stroke="currentColor"/>' } } }));
  const text = await iconSkills[0]!.run({} as BotContext, { query: "sword", set: "" }, {} as never);
  expect(text).toContain("- Lucide (ISC): lucide:sword");
  const insert = vi.fn(async (..._args: unknown[]) => ({ ids: [9], id: 9 }));
  const context = {
    workspaceId: "w", channels: async () => [{ id: 3, name: "ui", type: "design" }], read: async () => [], cursor: async () => {},
    write: () => ({ read: async () => [], call: insert, batch: insert, insert }),
  } as unknown as BotContext;
  await designPictureSkills.find((s) => s.name === "design_add_icon")!.run(context, { channel: "ui", icon: "lucide:sword", x: 10, y: 20, size: 48 }, {} as never);
  const sent = JSON.stringify(insert.mock.calls).replaceAll("\\", "");
  expect(sent).toMatch(/"width":48/);
  expect(sent).toMatch(/"height":24/);
  vi.unstubAllGlobals();
});
