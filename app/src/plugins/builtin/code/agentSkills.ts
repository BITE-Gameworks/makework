// Agent skills of code channels.
import * as Y from "yjs";
import { fromBase64, toBase64 } from "../../../core/liveText";
import { findChannel, rowsOfChannels } from "../../../agents/skillKit";
import type { AgentIndexer, AgentSkill, BotContext } from "../../types";
import { compareText } from "../../../core/text";
import type { ApiValue } from "../../../api/types";
import { desktop } from "../../../core/desktop";
import { saveTextCopy, toCodeFile } from "./data";
import { contentBlob } from "../../../core/content";

// The most of a file code_read_file gives.
const readLimit = 60_000;
import { isApproved, runFolderEntries, toRunConfig, type RunConfig } from "./runs";

type CodeFile = { id: number; parent_id: number | null; kind: string; name: string; hash: string | null };

async function codeEntries(context: BotContext, channelId: number): Promise<CodeFile[]> {
  const rows = (await context.read("code", "code_files", { channel_id: channelId })).filter((row) => row.deleted !== true);
  return rows.map((row) => ({
    id: Number(row.id), parent_id: row.parent_id == null ? null : Number(row.parent_id), kind: String(row.kind), name: String(row.name),
    hash: row.hash ? String(row.hash) : null,
  }));
}

const pathOf = (entries: CodeFile[], entry: CodeFile): string => {
  const parent = entries.find((e) => e.id === entry.parent_id);
  return parent ? `${pathOf(entries, parent)}/${entry.name}` : entry.name;
};

async function findFile(context: BotContext, channelId: number, path: string): Promise<{ entries: CodeFile[]; file?: CodeFile; parent: number | null; name: string }> {
  const parts = path.split("/").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) throw new Error("A file needs a path like src/main.py.");
  const entries = await codeEntries(context, channelId);
  let parent: number | null = null;
  const code = context.write("code");
  for (const folder of parts.slice(0, -1)) {
    let entry = entries.find((e) => e.kind === "folder" && e.parent_id === parent && e.name === folder);
    if (!entry) {
      const { id }: { id: number } = await code.call<{ id: number }>("add-folder", { channel_id: channelId, parent_id: parent, name: folder });
      entry = { id, parent_id: parent, kind: "folder", name: folder, hash: null };
      entries.push(entry);
    }
    parent = entry.id;
  }
  const name = parts.at(-1)!;
  return { entries, file: entries.find((e) => e.kind === "file" && e.parent_id === parent && e.name === name), parent, name };
}

async function loadText(context: BotContext, fileId: number): Promise<{ doc: Y.Doc; text: Y.Text }> {
  const doc = new Y.Doc();
  const rows = (await context.read("code", "code_updates", { file_id: fileId })).sort((a, b) => Number(a.id) - Number(b.id));
  for (const row of rows) Y.applyUpdate(doc, fromBase64(String(row.data)));
  return { doc, text: doc.getText("body") };
}

export const codeSkills: AgentSkill[] = [{
  name: "code_list_files",
  description: "Lists the files in a code channel.",
  args: { channel: "string" },
  permissions: ["read:code"], channelType: "code",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "code");
    const entries = await codeEntries(context, channel.id);
    const files = entries.filter((e) => e.kind === "file").map((e) => pathOf(entries, e)).sort(compareText);
    return files.length ? files.join("\n") : "The channel has no files.";
  },
}, {
  name: "code_read_file",
  description: "Reads one file of a code channel.",
  args: { channel: "string", path: "string" },
  permissions: ["read:code"], channelType: "code",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "code");
    const { file } = await findFile(context, channel.id, String(args.path));
    if (!file) throw new Error(`There is no file '${args.path}'.`);
    // A file nobody edited here yet (one taken in from disk) has only its stored copy.
    let text = (await loadText(context, file.id)).text.toString();
    if (!text && file.hash) text = await (await contentBlob(file.hash, "text/plain")).text();
    if (!text) return "(empty)";
    return text.length > readLimit ? `${text.slice(0, readLimit)}\n(cut here: ${text.length} characters in all)` : text;
  },
}, {
  name: "code_write_file",
  description: "Creates a file in a code channel, or replaces its whole content. Folders in the path are created.",
  args: { channel: "string", path: "string", content: "string" },
  permissions: ["read:code", "write:code"], channelType: "code",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "code");
    const content = String(args.content);
    const { file, parent, name } = await findFile(context, channel.id, String(args.path));
    const code = context.write("code");
    const id = file?.id ?? (await code.call<{ id: number }>("add-file", { channel_id: channel.id, parent_id: parent, name, size: content.length })).id;
    const { doc, text } = await loadText(context, id);
    const before = Y.encodeStateVector(doc);
    doc.transact(() => {
      text.delete(0, text.length);
      text.insert(0, content);
    });
    await code.call("add-update", { file_id: id, data: toBase64(Y.encodeStateAsUpdate(doc, before)) });
    await saveTextCopy(code, id, name, content, context.workspaceId);
    return `${file ? "Replaced" : "Created"} ${args.path} in #${channel.name} (${content.length} characters).`;
  },
}, {
  name: "code_run",
  description: "Runs one of a code channel's run configurations on this computer, in a terminal of the channel, with the channel's files as they are now. Waits up to wait seconds (at most 120) and returns how it ended, or that it still runs, with the end of its output. Only configurations the member approved on this computer run (running one once in the app approves it).",
  args: { channel: "string", run: "string", wait: "number" },
  permissions: ["read:code", "run:code"], channelType: "code",
  async run(context, args, env) {
    if (!desktop?.code) throw new Error("Runs need the MakeWork desktop app.");
    const { channel, config, place } = await runConfigOf(context, args);
    if (!isApproved(place, config, env.askerId ?? null))
      throw new Error(`"${config.name}" (${config.command}) isn't approved on this computer. Ask the member to run it once in #${channel.name}.`);
    const files = (await context.read("code", "code_files", { channel_id: channel.id })).filter((row) => row.deleted !== true).map((row) => toCodeFile(row as Record<string, ApiValue>));
    await desktop.code.sync(context.workspaceId, channel.id, runFolderEntries(files));
    const { codeSetting } = await import("./settings");
    const { openTerminal } = await import("./terminals");
    const shell = (codeSetting("terminal.shell") as string | undefined) || undefined;
    const key = await openTerminal(place, { workspaceId: context.workspaceId, channelId: channel.id, shell }, config.name, config.command);
    const until = Date.now() + Math.max(0, Math.min(maxWaitS, Number(args.wait) || 0)) * 1000;
    while (Date.now() < until && (await runState(place, key))?.running && !env.signal?.aborted) await new Promise((done) => setTimeout(done, 250));
    return runReport(config, place, key);
  },
}, {
  name: "code_run_output",
  description: "Shows how the latest run of a code channel's run configuration ended, or that it still runs, with the end of its output.",
  args: { channel: "string", run: "string" },
  permissions: ["read:code", "run:code"], channelType: "code",
  async run(context, args) {
    const { config, place } = await runConfigOf(context, args);
    const { terminals } = await import("./terminals");
    const latest = (terminals[place] ?? []).findLast((t) => t.title === config.name && t.command === config.command);
    if (!latest) return `"${config.name}" hasn't run on this computer since the app started.`;
    return runReport(config, place, latest.key);
  },
}, {
  name: "code_run_stop",
  description: "Stops the latest run of a code channel's run configuration, if it still runs.",
  args: { channel: "string", run: "string" },
  permissions: ["read:code", "run:code"], channelType: "code",
  async run(context, args) {
    const { config, place } = await runConfigOf(context, args);
    const { stopTerminal, terminals } = await import("./terminals");
    const latest = (terminals[place] ?? []).findLast((t) => t.title === config.name && t.running);
    if (!latest) return `"${config.name}" isn't running.`;
    stopTerminal(latest.key);
    return `Stopped "${config.name}".`;
  },
}];

const maxWaitS = 120;
const maxOutput = 4000;

async function runConfigOf(context: BotContext, args: Record<string, unknown>) {
  const channel = await findChannel(context, String(args.channel), "code");
  const configs = (await context.read("code", "code_runs", { channel_id: channel.id })).filter((row) => row.deleted !== true).map((row) => toRunConfig(row as Record<string, ApiValue>));
  const wanted = String(args.run ?? "").trim().toLowerCase();
  const config = configs.find((c) => c.name.toLowerCase() === wanted);
  if (!config) throw new Error(`#${channel.name} has no run configuration '${args.run}'. It has: ${configs.map((c) => c.name).join(", ") || "none"}.`);
  return { channel, config, place: `${context.workspaceId}:${channel.id}` };
}

// The terminal code loads with the first run, not with the skills.
const runState = async (place: string, key: number) => ((await import("./terminals")).terminals[place] ?? []).find((t) => t.key === key);

async function runReport(config: RunConfig, place: string, key: number): Promise<string> {
  const state = await runState(place, key);
  const { terminalOutput } = await import("./terminals");
  const how = !state ? "was closed" : state.running ? "is still running" : `ended with code ${state.exitCode ?? "unknown"}`;
  return `"${config.name}" (${config.command}) ${how}.\n${terminalOutput(key, maxOutput) || "(no output)"}`;
}


const maxScanned = 400;

export const codeIndex: AgentIndexer = {
  permissions: ["read:code"], noun: "code files and folders",
  async items(context, channels) {
    const rows = await rowsOfChannels(context, "code", "code_files", channels);
    const files = rows.filter((r) => r.kind === "file").slice(0, maxScanned);
    const byFile = new Map<number, string[]>();
    if (files.length) {
      const wanted = new Set(files.map((r) => Number(r.id)));
      for (const u of (await context.read("code", "code_updates")).sort((a, b) => Number(a.id) - Number(b.id)))
        if (wanted.has(Number(u.file_id))) byFile.set(Number(u.file_id), [...(byFile.get(Number(u.file_id)) ?? []), String(u.data)]);
    }
    return rows.map((r) => {
      const parts = byFile.get(Number(r.id));
      let text = "";
      if (parts) {
        const doc = new Y.Doc();
        for (const data of parts) Y.applyUpdate(doc, fromBase64(data));
        text = doc.getText("body").toString();
      }
      return { channelId: Number(r.channel_id), id: Number(r.id), label: String(r.name), text };
    });
  },
};
