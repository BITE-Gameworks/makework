import { solidView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { codeSkills, codeIndex } from "./agentSkills";
import CodeView from "./CodeView";
import { findByName, getFiles } from "./data";
import { codeDisk } from "./disk";
import { codeSettings } from "./settings";
import { codeOverview } from "./overview";
import { appVersion } from "../../../core/version";

export const codePlugin: ClientPlugin = {
  manifest: {
    id: "makework.code", icon: "channel-code", name: "Code", version: appVersion, description: "A collaborative code editor with a project file tree.", author: "MakeWork",
    contributes: {
      channelTypes: [
        { id: "code", label: "Code", description: "Files to edit together, with run and terminals", icon: "channel-code", loader: "list" },
      ],
    },
  },
  agentSkills: { code: [...codeSkills] },
  agentIndex: { code: codeIndex },
  channelViews: { code: solidView(CodeView) },
  overview: { code: codeOverview },
  disk: { code: codeDisk },
  settings: codeSettings,
  links: { code: {
    async resolve(target, context) {
      if (target.kind !== "file") return null;
      const [file] = await getFiles(context.api, context.channel.id, [Number(target.id)]);
      return file ? { title: file.name, icon: file.kind === "folder" ? "code-folder" : "code-file" } : null;
    },
    async search(query, context) {
      return (await findByName(context.api, context.channel.id, query, 5))
        .map((entry) => ({ kind: "file", id: entry.id, title: entry.name, icon: "code-file" }));
    },
  } },
};
