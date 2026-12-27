import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../src/api/client";
import { findChannel } from "../../src/agents/skillKit";
import { allSkills } from "../../src/agents/skills";
import { MockTransport } from "../../src/mock/transport";
import type { BotContext } from "../../src/plugins/types";
import { registerBuiltIn } from "../../src/plugins/registry";
import { bookmarksCore } from "../../src/plugins/builtin/bookmarks/plugin";
import { MockBackend } from "../../src/system/backend";
import { channels as channelsPlugin } from "../../src/system/channels";
import { code } from "../../src/system/code";
import { docs } from "../../src/system/docs";
import { files } from "../../src/system/files";
import { sheets } from "../../src/system/sheets";
import { tasks } from "../../src/system/tasks";
import { addIssue, assignTask } from "../../src/plugins/builtin/tasks/data";
import { installAgentSource } from "./source";

installAgentSource();

vi.mock("../../src/core/files", () => ({
  prepareUpload: async (file: File) => ({ file, url: `mwc:${"a".repeat(64)}`, existed: false }),
}));

const env = { ai: {}, imageSide: 512 };
const channelList = [
  { id: 1, name: "files", type: "files" }, { id: 2, name: "code", type: "code" }, { id: 3, name: "notes", type: "docs" },
  { id: 4, name: "board", type: "tasks" }, { id: 5, name: "numbers", type: "sheets" },
];

function setup() {
  const backend = new MockBackend({ userId: 7 });
  for (const plugin of [files, code, docs, tasks, sheets]) backend.load(plugin);
  const api = new ApiClient(new MockTransport(backend));
  const context = {
    workspaceId: "w", bot: { id: 1, nickname: "Bot" }, mark: () => {}, marks: () => [], channels: async () => channelList, granted: () => true, cursor: async () => {},
    read: async (plugin: string, table: string, where?: Record<string, never>) => api.plugin(plugin).read(table, where),
    write: (plugin: string) => api.plugin(plugin),
    messages: async () => [], member: () => ({ displayName: "x" }),
  } as unknown as BotContext;
  const run = (name: string, args: Record<string, string | number>) => allSkills().find((s) => s.name === name)!.run(context, args, env);
  return { api, context, run };
}

describe("agent skills across channel types", () => {
  it("sends a text file to a files channel, and says so when a name points at the wrong kind of channel", async () => {
    const { api, run, context } = setup();
    expect(await run("files_write_text", { channel: "files", path: "notes/todo.txt", content: "buy milk" })).toMatch(/Created notes\/todo.txt/);
    expect(await run("files_list", { channel: "files" })).toBe("notes/\nnotes/todo.txt");
    expect((await api.plugin("files").read("files_entries")).find((e) => e.name === "todo.txt")).toMatchObject({ mime: "text/plain", size: 8 });
    await expect(run("files_write_text", { channel: "code", path: "a.txt", content: "x" })).rejects.toThrow(/#code is a code channel, not a files channel/);
    // An unknown name with a single files channel means that one.
    expect(await run("files_write_text", { channel: "the files channel", path: "b.txt", content: "y" })).toMatch(/in #files/);
    await expect(findChannel(context, "nope", "chat")).rejects.toThrow(/No chat channel/);
    // A specific name that isn't there is never taken to mean the only channel of the type.
    await expect(run("files_write_text", { channel: "secret-files", path: "c.txt", content: "z" })).rejects.toThrow(/No files channel named 'secret-files'/);
    expect((await findChannel(context, "", "files")).name).toBe("files");
    expect((await findChannel(context, "file", "files")).name).toBe("files");
  });

  it("tells channels with the same name apart by their category", async () => {
    const boards = [{ id: 4, name: "board", type: "tasks", category: "Art" }, { id: 6, name: "board", type: "tasks", category: "Code" }];
    const context = { channels: async () => boards } as unknown as BotContext;
    await expect(findChannel(context, "board", "tasks")).rejects.toThrow(/name one with its category: Art\/board, Code\/board/);
    expect((await findChannel(context, "code/Board", "tasks")).id).toBe(6);
  });

  it("writes docs pages, tasks and sheet cells, then finds them by search", async () => {
    const { run } = setup();
    await run("docs_write", { channel: "notes", title: "Launch plan", text: "Ship the zebra feature on Friday." });
    await run("docs_write", { channel: "notes", title: "Launch plan", text: "Ship the giraffe feature on Monday." });
    expect(await run("docs_read", { channel: "notes", title: "launch" })).toBe("Ship the giraffe feature on Monday.");
    await run("tasks_add", { channel: "board", title: "Buy giraffe food", notes: "hay", column: "" });
    await run("sheets_set", { channel: "numbers", sheet: "", cell: "B2", value: "42" });
    await run("sheets_set", { channel: "numbers", sheet: "", cell: "B3", value: "=B2*2" });
    expect(await run("sheets_read", { channel: "numbers", sheet: "" })).toMatch(/B2=42\nB3==B2\*2/);
    const found = await run("search", { words: "giraffe" });
    expect(found).toMatch(/docs #notes\] Launch plan/);
    expect(found).toMatch(/tasks #board\] Buy giraffe food/);
    expect(found).not.toMatch(/zebra/);
    expect(await run("search", { words: "nothingnamedthis" })).toBe("Nothing found.");
    const overview = await run("workspace_overview", {}) as string;
    expect(overview).toMatch(/#notes \(docs\): 1 pages: Launch plan/);
    expect(overview).toMatch(/#board \(tasks\): 1 tasks: Buy giraffe food/);
    expect(overview).toMatch(/#files \(files\): 0 files and folders/);
  });
});

describe("assigned tasks", () => {
  it("lists what is assigned to the agent and tags it when done", async () => {
    const { api, run } = setup();
    await run("tasks_add", { channel: "board", title: "Fix the jump", notes: "Feels floaty", column: "" });
    await run("tasks_add", { channel: "board", title: "Draw the boss", notes: "", column: "" });
    const [jump] = (await api.plugin("tasks").read("tasks_tasks")).filter((t) => t.title === "Fix the jump");
    expect(await run("tasks_assigned", { finished: "no" })).toBe("Nothing is assigned to you.");
    await assignTask(api.plugin("tasks"), Number(jump.id), 1, true);
    const mine = await run("tasks_assigned", { finished: "no" }) as string;
    expect(mine).toMatch(/#board:\n- Fix the jump \(.+\)\n {2}Feels floaty/);
    expect(mine).not.toMatch(/Draw the boss/);

    expect(await run("tasks_tag", { channel: "board", task: "fix the jump", tag: "#needs-testing" })).toBe("Tagged 'Fix the jump' with #needs-testing.");
    expect(await run("tasks_assigned", { finished: "no" })).toMatch(/Fix the jump \(.+\) #needs-testing/);
    expect(await run("tasks_tag", { channel: "board", task: "Fix the jump", tag: "needs-testing" })).toBe("'Fix the jump' already has #needs-testing.");
    expect(await run("tasks_untag", { channel: "board", task: "Fix the jump", tag: "needs-testing" })).toBe("Took #needs-testing off 'Fix the jump'.");
    expect(await run("tasks_assigned", { finished: "no" })).not.toMatch(/#needs-testing/);
  });

  it("leaves finished tasks out unless asked for", async () => {
    const { api, run } = setup();
    await run("tasks_add", { channel: "board", title: "Fix the jump", notes: "", column: "" });
    const [jump] = await api.plugin("tasks").read("tasks_tasks");
    await assignTask(api.plugin("tasks"), Number(jump.id), 1, true);
    const done = (await api.plugin("tasks").read("tasks_columns")).find((c) => c.is_done === true)!;
    await run("tasks_move", { channel: "board", task: "Fix the jump", column: String(done.name) });
    expect(await run("tasks_assigned", { finished: "no" })).toBe("Nothing unfinished is assigned to you.\n(1 finished item left out)");
    expect(await run("tasks_assigned", { finished: "yes" })).toMatch(/- Fix the jump/);
    expect(await run("tasks_list", { channel: "board", finished: "no" })).toMatch(new RegExp(`${String(done.name)} \\(done\\): 1 task, not listed`));
    expect(await run("tasks_list", { channel: "board", finished: "yes" })).toMatch(/- Fix the jump/);
  });

  it("leaves out issues waiting for a test of the agent's work, until someone answers", async () => {
    const { api, run } = setup();
    const tasks = api.plugin("tasks");
    const { id } = await addIssue(tasks, 4, { title: "Stuck door", severity: "low", steps: "It never opens" });
    await assignTask(tasks, id, 1, true);
    await run("tasks_comment", { channel: "board", task: "door", text: "Oiled it.", mention: "" });
    expect(await run("tasks_move", { channel: "board", task: "door", column: "Needs testing" })).toBe("Set 'Stuck door' to Needs testing.");
    const [comment] = await tasks.read("tasks_comments");
    const answer = async (author: number) => tasks.update("tasks_comments", { author_id: author }, { id: Number(comment.id) });
    await answer(1);
    expect(await run("tasks_assigned", { finished: "no" })).toMatch(/^Nothing unfinished is assigned to you\.\n\(1 waiting/);
    await answer(7);
    expect(await run("tasks_assigned", { finished: "no" })).toMatch(/- Stuck door \(issue, Needs testing\)/);
    expect(await run("tasks_list", { channel: "board", finished: "no" })).toMatch(/Issues:\n- Stuck door \(Needs testing\)/);
    expect(await run("tasks_read", { channel: "board", task: "door" })).toMatch(/^Stuck door \(issue, Needs testing\)\nIt never opens\n.+: Oiled it\./);
  });

  it("also lists what is assigned to the member the agent works for", async () => {
    const { api, context, run } = setup();
    await run("tasks_add", { channel: "board", title: "Draw the boss", notes: "", column: "" });
    const [boss] = await api.plugin("tasks").read("tasks_tasks");
    await assignTask(api.plugin("tasks"), Number(boss.id), 7, true);
    const skill = allSkills().find((s) => s.name === "tasks_assigned")!;
    const listed = await skill.run(context, { finished: "no" }, { ...env, askerId: 7 }) as string;
    expect(listed).toMatch(/^Assigned to you:\nNothing is assigned to you\./);
    expect(listed).toMatch(/Assigned to x, whom you work for:\n#board:\n- Draw the boss/);
  });
});

describe("channel setup skills", () => {
  it("adds a missing built-in as the bot before creating channels and only needs Manage plugins once", async () => {
    registerBuiltIn(bookmarksCore, { workspacePackage: async () => new Uint8Array([1]) });
    const backend = new MockBackend({ userId: 7 });
    backend.load(channelsPlugin);
    const channels = new ApiClient(new MockTransport(backend)).plugin("channels");
    const call = vi.spyOn(channels, "call");
    const can = vi.fn().mockReturnValue(false);
    const context = {
      workspaceId: "w", bot: { id: 7 }, can, channels: async () => [],
      read: (_plugin: string, table: string) => channels.read(table), write: () => channels,
    } as unknown as BotContext;
    const skill = allSkills().find((s) => s.name === "channels_create")!;
    const create = (type: string, name: string) => skill.run(context, { type, name, category: "" }, env);
    await create("bookmarks", "links");
    expect(call.mock.calls.map(([action]) => action)).toEqual(["add-category", "add-channel"]);
    can.mockReturnValue(true);
    await create("bookmarks", "references");
    expect(call.mock.calls.map(([action]) => action)).toEqual(["add-category", "add-channel", "add-plugin", "add-channel"]);
    expect(await channels.read("channels_plugins")).toMatchObject([{ plugin_id: bookmarksCore.manifest.id }]);
    for (const type of ["bookmarks", "paint", "video"]) expect(skill.description).toContain(type);
  });

  it("makes a category and a channel in it, then renames the channel", async () => {
    const backend = new MockBackend({ userId: 7 });
    backend.load(channelsPlugin);
    const api = new ApiClient(new MockTransport(backend));
    let list: { id: number; name: string; type: string; category?: string }[] = [];
    const refresh = async () => {
      const cats = await api.plugin("channels").read("channels_categories");
      list = (await api.plugin("channels").read("channels_channels")).map((c) => ({ id: Number(c.id), name: String(c.name), type: String(c.type), category: String(cats.find((k) => k.id === c.category_id)?.name) }));
    };
    const context = {
      channels: async () => { await refresh(); return list; }, granted: () => true,
      read: (plugin: string, table: string) => api.plugin(plugin).read(table), write: (plugin: string) => api.plugin(plugin),
    } as unknown as BotContext;
    const run = (name: string, args: Record<string, string | number>) => allSkills().find((s) => s.name === name)!.run(context, args, env);
    await run("channels_create", { name: "Road Map", type: "tasks", category: "Planning" });
    await run("channels_create", { name: "road map", type: "tasks", category: "planning" });
    await run("channels_rename", { channel: "road-map", name: "roadmap" });
    await refresh();
    expect(list.map((c) => `${c.category}/${c.name}:${c.type}`)).toEqual(["Planning/roadmap:tasks"]);
    await expect(run("channels_create", { name: "x", type: "bogus", category: "" })).rejects.toThrow("no channel type");
  });
});

describe("a board connected to a repository", () => {
  const commit = { id: 12, repo_id: 3, sha: "abcdef1234", author_name: "Bo", authored_at: "2030-01-01", message: "Make the jump snappier" };
  function connected() {
    const base = setup();
    const own = base.context.read;
    const tablesOf: Record<string, Record<string, unknown>[]> = {
      tasks_connections: [{ id: 1, channel_id: 4, connected_id: 9 }], git_repos: [{ id: 3, channel_id: 9, sub_path: "" }], git_commits: [commit],
    };
    const context = {
      ...base.context, channels: async () => [...channelList, { id: 9, name: "game", type: "git" }],
      read: async (plugin: string, table: string, where?: Record<string, never>) => tablesOf[table] ?? own(plugin, table, where),
    } as unknown as BotContext;
    return { api: base.api, run: (name: string, args: Record<string, string | number>) => allSkills().find((s) => s.name === name)!.run(context, args, env) };
  }

  it("tells agents to do the work there", async () => {
    const { api, run } = connected();
    await run("tasks_add", { channel: "board", title: "Fix the jump", notes: "", column: "" });
    const [jump] = await api.plugin("tasks").read("tasks_tasks");
    await assignTask(api.plugin("tasks"), Number(jump.id), 1, true);
    expect(await run("tasks_list", { channel: "board", finished: "no" })).toMatch(/version control channel game: ask git_local_folder/);
    expect(await run("tasks_assigned", { finished: "no" })).toMatch(/version control channel game.*tasks_comment, with the commit in mention/);
    expect(await run("tasks_read", { channel: "", task: "jump" })).toMatch(/Board: board\nThe work is done in .*version control channel game/);
    expect(await run("tasks_move", { channel: "", task: "jump", column: "Doing" })).toBe("Moved 'Fix the jump' to Doing.");
    await expect(run("tasks_read", { channel: "", task: "nothing like it" })).rejects.toThrow(/any board you can see/);
  });

  it("mentions a commit in a comment, or names it when it isn't imported", async () => {
    const { api, run } = connected();
    await run("tasks_add", { channel: "board", title: "Fix the jump", notes: "", column: "" });
    expect(await run("tasks_comment", { channel: "board", task: "jump", text: "Done.", mention: "abcdef1" })).toBe("Commented on 'Fix the jump'.");
    expect(await run("tasks_comment", { channel: "board", task: "jump", text: "Also", mention: "fff0000" })).toMatch(/No commit like 'fff0000' is in #game yet/);
    const bodies = (await api.plugin("tasks").read("tasks_comments")).map((c) => c.body);
    expect(bodies).toEqual(["Done. [abcdef1 Make the jump snappier](makework://w/9/commit/12)", "Also `fff0000`"]);
  });
});
