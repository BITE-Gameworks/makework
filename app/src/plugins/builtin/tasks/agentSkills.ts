// Agent skills of tasks channels.
import { decodeEmoji } from "../../../markdown/emoji";
import { claimOrBusy } from "../../../agents/locks";
import { agentSource } from "../../../agents/source";
import { linkUrl } from "../../../core/linkText";
import { channelPath, findChannel, rowsOfChannels } from "../../../agents/skillKit";
import type { AgentIndexer, AgentSkill, BotContext } from "../../types";
import { compareText } from "../../../core/text";
import { addComment, addTag, addTask, columnsOf, connectedId, editTask, moveTask, tagTask } from "./data";

// How many of the newest things tasks_comment looks through for its mention.
const mentionDepth = 500;

const lower = (value: unknown) => String(value ?? "").trim().toLowerCase();
// ---- tasks
type Column = { id: number; name: string; done: boolean };
type Task = { id: number; title: string; notes: string; column: number };

async function board(context: BotContext, channelId: number): Promise<{ columns: Column[]; tasks: Task[] }> {
  // A board gets its default columns when first opened; opening it here is a change, so only for bots that may make one.
  if (context.granted("write:tasks") && (await context.read("tasks", "tasks_columns", { channel_id: channelId })).length === 0)
    await columnsOf(context.write("tasks"), channelId);
  const columns = (await context.read("tasks", "tasks_columns", { channel_id: channelId })).filter((r) => r.deleted !== true)
    .sort((a, b) => Number(a.position) - Number(b.position)).map((r) => ({ id: Number(r.id), name: decodeEmoji(String(r.name)), done: r.is_done === true }));
  const tasks = (await context.read("tasks", "tasks_tasks", { channel_id: channelId })).filter((r) => r.deleted !== true && !r.archived_at)
    .map((r) => ({ id: Number(r.id), title: decodeEmoji(String(r.title ?? "")), notes: decodeEmoji(String(r.notes ?? "")), column: Number(r.column_id) }));
  return { columns, tasks };
}

// The `finished` argument: done tasks and resolved issues are left out unless asked for, as boards keep hundreds.
const finishedArg = "finished: yes to also list tasks in done columns and resolved issues, no to leave them out (usually enough).";
const wantsFinished = (args: Record<string, string | number>) => /^(yes|true|1|y)$/i.test(String(args.finished ?? "").trim());
const leftOut = (count: number) => (count ? `\n(${count} finished ${count === 1 ? "item" : "items"} left out)` : "");

const findTask = (tasks: Task[], title: string) => tasks.find((t) => lower(t.title) === lower(title)) ?? tasks.find((t) => lower(t.title).includes(lower(title)));
const findColumn = (columns: Column[], name: string) => columns.find((c) => lower(c.name) === lower(name)) ?? columns.find((c) => lower(c.name).includes(lower(name)));

// The channel a board is connected to, when its type offers things to mention; a workspace with an older Tasks plugin
// has no connections.
async function connectionOf(context: BotContext, boardId: number) {
  const connected = connectedId(await context.read("tasks", "tasks_connections", { channel_id: boardId }).catch(() => []) as Parameters<typeof connectedId>[0]);
  const channel = connected === null ? undefined : (await context.channels()).find((c) => c.id === connected);
  const source = channel && agentSource().mentions(channel.type);
  return channel && source ? { channel, source } : null;
}

// Where a board's work is done, for the end of what its skills answer.
async function workNote(context: BotContext, boardId: number): Promise<string> {
  const found = await connectionOf(context, boardId);
  if (!found) return "";
  const { channel, source } = found;
  return `\n${source.work?.(channelPath(channel)) ?? `The work is done in the channel ${channelPath(channel)}.`} `
    + `When done, say so on the task with tasks_comment, with the ${source.noun} in mention.`;
}

const connectedHint = "A board can be connected to the version control channel its work belongs in: the answer then says so, and the work is to be done there.";

export const tasksSkills: AgentSkill[] = [{
  name: "tasks_list",
  description: `Lists the columns of a task board with their tasks. ${connectedHint} ${finishedArg}`,
  args: { channel: "string", finished: "string" },
  permissions: ["read:tasks"], channelType: "tasks",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "tasks");
    const { columns, tasks } = await board(context, channel.id);
    const finished = wantsFinished(args);
    return columns.map((c) => {
      const own = tasks.filter((t) => t.column === c.id);
      if (c.done && !finished) return `${c.name} (done): ${own.length} ${own.length === 1 ? "task" : "tasks"}, not listed`;
      return `${c.name}${c.done ? " (done)" : ""}:\n${own.map((t) => `- ${t.title}`).join("\n") || "- (none)"}`;
    }).join("\n") + await workNote(context, channel.id);
  },
}, {
  name: "tasks_add",
  description: "Adds a task to a task board. Column may be empty for the first column.",
  args: { channel: "string", title: "string", notes: "string", column: "string" },
  permissions: ["read:tasks", "write:tasks"], channelType: "tasks",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "tasks");
    const { columns } = await board(context, channel.id);
    const column = String(args.column).trim() ? findColumn(columns, String(args.column)) : columns[0];
    if (!column) throw new Error(`There is no column '${args.column}'. Columns: ${columns.map((c) => c.name).join(", ")}.`);
    const tasks = context.write("tasks");
    const { id } = await addTask(tasks, channel.id, String(args.title), column.id);
    if (String(args.notes).trim()) await editTask(tasks, { id, title: String(args.title), notes: String(args.notes) });
    return `Added '${args.title}' to ${column.name} on #${channel.name}.`;
  },
}, {
  name: "tasks_move",
  description: "Moves a task (found by its title) to another column of the board.",
  args: { channel: "string", task: "string", column: "string" },
  permissions: ["read:tasks", "write:tasks"], channelType: "tasks",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "tasks");
    const { columns, tasks } = await board(context, channel.id);
    const task = findTask(tasks, String(args.task));
    if (!task) throw new Error(`There is no task '${args.task}'.`);
    const column = findColumn(columns, String(args.column));
    if (!column) throw new Error(`There is no column '${args.column}'. Columns: ${columns.map((c) => c.name).join(", ")}.`);
    claimOrBusy(context, channel.id, `task:${task.id}`, `The task '${task.title}'`);
    await moveTask(context.write("tasks"), task.id, column.id, null);
    return `Moved '${task.title}' to ${column.name}.`;
  },
}, {
  name: "tasks_assigned",
  description: `Lists the tasks and issues assigned to you and to the member you work for, on every task board you can see, with their column or status, tags and notes. ${connectedHint} ${finishedArg}`,
  args: { finished: "string" },
  permissions: ["read:tasks"], channelType: "tasks",
  async run(context, args, env) {
    const people = [{ id: context.bot.id, title: "you" }];
    if (env.askerId !== undefined && env.askerId !== context.bot.id)
      people.push({ id: env.askerId, title: `${context.member(env.askerId).displayName}, whom you work for` });
    const boards = (await context.channels()).filter((c) => c.type === "tasks");
    const [rows, assignees, links, tags, columns] = await Promise.all([
      rowsOfChannels(context, "tasks", "tasks_tasks", boards), context.read("tasks", "tasks_assignees"), context.read("tasks", "tasks_task_tags"),
      context.read("tasks", "tasks_tags"), context.read("tasks", "tasks_columns"),
    ]);
    const tagName = new Map(tags.filter((t) => t.deleted !== true).map((t) => [Number(t.id), String(t.name)]));
    const column = new Map(columns.map((c) => [Number(c.id), { name: decodeEmoji(String(c.name)), done: c.is_done === true }]));
    const line = (r: Record<string, unknown>) => {
      const where = r.kind === "issue" ? `issue, ${String(r.status ?? "open")}` : (() => {
        const c = column.get(Number(r.column_id));
        return c ? `${c.name}${c.done ? ", done" : ""}` : "task";
      })();
      const tagged = links.filter((l) => Number(l.task_id) === Number(r.id)).map((l) => tagName.get(Number(l.tag_id))).filter(Boolean).map((t) => ` #${t}`).join("");
      const notes = decodeEmoji(String(r.notes ?? "")).trim();
      return `- ${decodeEmoji(String(r.title ?? ""))} (${where})${tagged}${notes ? `\n  ${notes.slice(0, 400).replaceAll("\n", "\n  ")}` : ""}`;
    };
    const isFinished = (r: Record<string, unknown>) =>
      r.kind === "issue" ? r.status === "resolved" : column.get(Number(r.column_id))?.done === true;
    const notes = new Map(await Promise.all(boards.map(async (b) => [b.id, await workNote(context, b.id)] as const)));
    const listFor = (id: number, title: string) => {
      // Tasks from before multiple assignees name one person in assignee_id.
      const theirs = new Set(assignees.filter((a) => Number(a.user_id) === id).map((a) => Number(a.task_id)));
      const all = rows.filter((r) => theirs.has(Number(r.id)) || Number(r.assignee_id) === id);
      const assigned = wantsFinished(args) ? all : all.filter((r) => !isFinished(r));
      const skipped = leftOut(all.length - assigned.length);
      if (!assigned.length) return `Nothing ${skipped ? "unfinished " : ""}is assigned to ${title}.${skipped}`;
      return boards.map((b) => {
        const own = assigned.filter((r) => Number(r.channel_id) === b.id);
        return own.length ? `#${channelPath(b)}:\n${own.map(line).join("\n")}${notes.get(b.id) ?? ""}` : "";
      }).filter(Boolean).join("\n\n") + skipped;
    };
    if (people.length === 1) return listFor(context.bot.id, "you");
    return people.map(({ id, title }) => `Assigned to ${title}:\n${listFor(id, title)}`).join("\n\n");
  },
}, {
  name: "tasks_comment",
  description: "Comments on a task or issue (found by its title). mention links something of the channel the board is connected to, such as the "
    + "commit that did the work: the start of its sha or words of its message (empty for none).",
  args: { channel: "string", task: "string", text: "string", mention: "string" },
  permissions: ["read:tasks", "write:tasks"], channelType: "tasks",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "tasks");
    const task = findTask((await board(context, channel.id)).tasks, String(args.task));
    if (!task) throw new Error(`There is no task or issue '${args.task}' on #${channel.name}.`);
    const text = String(args.text ?? "").trim();
    const wanted = String(args.mention ?? "").trim();
    let mention = "";
    let note = "";
    if (wanted) {
      const found = await connectionOf(context, channel.id);
      const hit = found && (await found.source.recent(wanted, mentionDepth, {
        channelId: found.channel.id, read: (table, where) => context.read(found.channel.type, table, where),
      }).catch(() => []))[0];
      if (hit) mention = `[${hit.title.replace(/[[\]]/g, "")}](${linkUrl({ workspaceId: context.workspaceId, channelId: found.channel.id, target: { kind: hit.kind, id: hit.id } })})`;
      else {
        mention = `\`${wanted.replaceAll("`", "")}\``;
        note = found ? ` No ${found.source.noun} like '${wanted}' is in #${found.channel.name} yet (it may not be pushed or imported), so it is named without a link.`
          : ` #${channel.name} isn't connected to a channel, so '${wanted}' is named without a link.`;
      }
    }
    const body = [text, mention].filter(Boolean).join(" ");
    if (!body) throw new Error("A comment needs some text.");
    await addComment(context.write("tasks"), task.id, body);
    return `Commented on '${task.title}'.${note}`;
  },
}, {
  name: "tasks_tag",
  description: "Puts a tag on a task or issue (found by its title). A tag the board doesn't have yet is made. Tag names are a-z, digits and '-'.",
  args: { channel: "string", task: "string", tag: "string" },
  permissions: ["read:tasks", "write:tasks"], channelType: "tasks",
  run: (context, args) => setTag(context, args, true),
}, {
  name: "tasks_untag",
  description: "Takes a tag off a task or issue (found by its title).",
  args: { channel: "string", task: "string", tag: "string" },
  permissions: ["read:tasks", "write:tasks"], channelType: "tasks",
  run: (context, args) => setTag(context, args, false),
}];

async function setTag(context: BotContext, args: Record<string, string | number>, on: boolean): Promise<string> {
  const channel = await findChannel(context, String(args.channel), "tasks");
  const { tasks } = await board(context, channel.id);
  const task = findTask(tasks, String(args.task));
  if (!task) throw new Error(`There is no task or issue '${args.task}' on #${channel.name}.`);
  const name = lower(args.tag).replace(/^#/, "");
  const write = context.write("tasks");
  const tags = (await context.read("tasks", "tasks_tags", { channel_id: channel.id })).filter((t) => t.deleted !== true);
  let tagId = tags.find((t) => lower(t.name) === name)?.id as number | undefined;
  if (tagId === undefined) {
    if (!on) return `'${task.title}' doesn't have #${name}.`;
    tagId = (await addTag(write, channel.id, name)).id;
  }
  const has = (await context.read("tasks", "tasks_task_tags", { task_id: task.id, tag_id: tagId })).length > 0;
  if (has === on) return `'${task.title}' ${on ? "already has" : "doesn't have"} #${name}.`;
  claimOrBusy(context, channel.id, `task:${task.id}`, `The task '${task.title}'`);
  // tagTask toggles: it puts the tag on, or takes it off when it is there.
  await tagTask(write, task.id, tagId);
  return on ? `Tagged '${task.title}' with #${name}.` : `Took #${name} off '${task.title}'.`;
}


export const tasksIndex: AgentIndexer = {
  permissions: ["read:tasks"], noun: "tasks",
  async items(context, channels) {
    return (await rowsOfChannels(context, "tasks", "tasks_tasks", channels)).map((r) => ({
      channelId: Number(r.channel_id), id: Number(r.id), label: decodeEmoji(String(r.title ?? "")), text: decodeEmoji(String(r.notes ?? "")),
    }));
  },
  cardText: (items) => items.slice(0, 300).map((i) => `${i.label} ${i.text ?? ""}`.trim()).sort(compareText).join("\n"),
};
