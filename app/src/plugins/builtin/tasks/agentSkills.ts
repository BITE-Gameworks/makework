// Agent skills of tasks channels.
import { decodeEmoji } from "../../../markdown/emoji";
import { claimOrBusy } from "../../../agents/locks";
import { agentSource } from "../../../agents/source";
import { linkUrl } from "../../../core/linkText";
import { channelPath, findChannel, rowsOfChannels } from "../../../agents/skillKit";
import type { AgentIndexer, AgentSkill, BotContext } from "../../types";
import { compareText } from "../../../core/text";
import {
  addComment, addTag, addTask, columnsOf, connectedId, editTask, issueStatuses, moveTask, setStatus, statusLabel, tagTask,
} from "./data";

// How many of the newest things tasks_comment looks through for its mention.
const mentionDepth = 500;
// How many of a task's newest comments tasks_read gives.
const readComments = 20;

const lower = (value: unknown) => String(value ?? "").trim().toLowerCase();
// ---- tasks
type Column = { id: number; name: string; done: boolean };
type Task = { id: number; title: string; notes: string; column: number; issue: boolean; status: string };

async function board(context: BotContext, channelId: number): Promise<{ columns: Column[]; tasks: Task[] }> {
  // A board gets its default columns when first opened; opening it here is a change, so only for bots that may make one.
  if (context.granted("write:tasks") && (await context.read("tasks", "tasks_columns", { channel_id: channelId })).length === 0)
    await columnsOf(context.write("tasks"), channelId);
  const columns = (await context.read("tasks", "tasks_columns", { channel_id: channelId })).filter((r) => r.deleted !== true)
    .sort((a, b) => Number(a.position) - Number(b.position)).map((r) => ({ id: Number(r.id), name: decodeEmoji(String(r.name)), done: r.is_done === true }));
  const tasks = (await context.read("tasks", "tasks_tasks", { channel_id: channelId })).filter((r) => r.deleted !== true && !r.archived_at)
    .map((r) => ({ id: Number(r.id), title: decodeEmoji(String(r.title ?? "")), notes: decodeEmoji(String(r.notes ?? "")), column: Number(r.column_id),
      issue: r.kind === "issue", status: String(r.status ?? "triage") }));
  return { columns, tasks };
}

// The `finished` argument: done tasks and resolved issues are left out unless asked for, as boards keep hundreds.
const finishedArg = "finished: yes to also list tasks in done columns, resolved issues and issues waiting for a test of your work, no to leave them out (usually enough).";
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

// The board a call is about and its task. Without a channel every board is searched, a whole title before a part of one,
// so an agent given a task needs nothing else to find it.
async function taskFor(context: BotContext, args: Record<string, string | number>) {
  const named = String(args.channel ?? "").trim();
  const boards = named ? [await findChannel(context, named, "tasks")] : (await context.channels()).filter((c) => c.type === "tasks");
  const found = (await Promise.all(boards.map(async (channel) => {
    const { columns, tasks } = await board(context, channel.id);
    const task = findTask(tasks, String(args.task));
    return task ? [{ channel, columns, task }] : [];
  }))).flat();
  const exact = found.filter(({ task }) => lower(task.title) === lower(args.task));
  const matches = exact.length ? exact : found;
  if (!matches.length) throw new Error(`There is no task or issue '${args.task}' on ${named ? `#${boards[0].name}` : "any board you can see"}.`);
  if (matches.length > 1)
    throw new Error(`Several boards have such a task; name the channel too: ${matches.map(({ channel, task }) => `'${task.title}' on ${channelPath(channel)}`).join(", ")}.`);
  return matches[0];
}

const anyBoard = "channel: its board, empty to look on every board.";

// Where a board's work is done, for the end of what its skills answer.
async function workNote(context: BotContext, boardId: number): Promise<string> {
  const found = await connectionOf(context, boardId);
  if (!found) return "";
  const { channel, source } = found;
  return `\n${source.work?.(channelPath(channel), { workspaceId: context.workspaceId, channelId: channel.id }) ?? `The work is done in the channel ${channelPath(channel)}.`} `
    + `When done, say so on the task with tasks_comment, with the ${source.noun} in mention.`;
}

// An issue waiting for a person to test what the bot did: its newest comment is the bot's own.
async function waitsForTest(context: BotContext, issue: Record<string, unknown>): Promise<boolean> {
  if (issue.kind !== "issue" || issue.status !== "needs_testing") return false;
  const comments = (await context.read("tasks", "tasks_comments", { task_id: Number(issue.id) })).filter((c) => c.deleted !== true);
  const newest = comments.reduce<Record<string, unknown> | null>((last, c) => (!last || Number(c.id) > Number(last.id) ? c : last), null);
  return newest !== null && Number(newest.author_id) === context.bot.id;
}

function issueLines(issues: Task[], finished: boolean): string {
  const listed = issues.filter((i) => finished || i.status !== "resolved");
  if (!issues.length) return "";
  const resolved = issues.length - listed.length;
  return `\nIssues:\n${listed.map((i) => `- ${i.title} (${statusLabel(i.status)})`).join("\n") || "- (none open)"}${resolved ? `\n(${resolved} resolved, not listed)` : ""}`;
}

const connectedHint = "A board can be connected to the version control channel its work belongs in: the answer then says so, and the work is to be done there.";

export const tasksSkills: AgentSkill[] = [{
  name: "tasks_list",
  description: `Lists the columns of a task board with their tasks, and its issues with their status. ${connectedHint} ${finishedArg}`,
  args: { channel: "string", finished: "string" },
  permissions: ["read:tasks"], channelType: "tasks",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "tasks");
    const { columns, tasks } = await board(context, channel.id);
    const finished = wantsFinished(args);
    return columns.map((c) => {
      const own = tasks.filter((t) => !t.issue && t.column === c.id);
      if (c.done && !finished) return `${c.name} (done): ${own.length} ${own.length === 1 ? "task" : "tasks"}, not listed`;
      return `${c.name}${c.done ? " (done)" : ""}:\n${own.map((t) => `- ${t.title}`).join("\n") || "- (none)"}`;
    }).join("\n") + issueLines(tasks.filter((t) => t.issue), finished) + await workNote(context, channel.id);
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
  description: `Moves a task (found by its title) to another column of the board, or sets an issue's status: ${issueStatuses.map((s) => s.label).join(", ")}. ${anyBoard}`,
  args: { channel: "string", task: "string", column: "string" },
  permissions: ["read:tasks", "write:tasks"], channelType: "tasks",
  async run(context, args) {
    const { channel, columns, task } = await taskFor(context, args);
    if (task.issue) {
      const status = issueStatuses.find((s) => lower(s.label) === lower(args.column) || s.value === lower(args.column));
      if (!status) throw new Error(`'${task.title}' is an issue; its status can be ${issueStatuses.map((s) => s.label).join(", ")}.`);
      claimOrBusy(context, channel.id, `task:${task.id}`, `The issue '${task.title}'`);
      await setStatus(context.write("tasks"), task.id, status.value);
      return `Set '${task.title}' to ${status.label}.`;
    }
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
      const where = r.kind === "issue" ? `issue, ${statusLabel(String(r.status ?? "triage"))}` : (() => {
        const c = column.get(Number(r.column_id));
        return c ? `${c.name}${c.done ? ", done" : ""}` : "task";
      })();
      const tagged = links.filter((l) => Number(l.task_id) === Number(r.id)).map((l) => tagName.get(Number(l.tag_id))).filter(Boolean).map((t) => ` #${t}`).join("");
      const notes = decodeEmoji(String(r.notes ?? "")).trim();
      return `- ${decodeEmoji(String(r.title ?? ""))} (${where})${tagged}${notes ? `\n  ${notes.slice(0, 400).replaceAll("\n", "\n  ")}` : ""}`;
    };
    const isFinished = (r: Record<string, unknown>) =>
      r.kind === "issue" ? r.status === "resolved" : column.get(Number(r.column_id))?.done === true;
    const tested = new Set((await Promise.all(rows.map(async (r) => ((await waitsForTest(context, r)) ? Number(r.id) : 0)))).filter(Boolean));
    const notes = new Map(await Promise.all(boards.map(async (b) => [b.id, await workNote(context, b.id)] as const)));
    // Tasks assigned to both people are listed once, as a board's note is said once.
    const listedBefore = new Set<number>();
    const listFor = (id: number, title: string) => {
      // Tasks from before multiple assignees name one person in assignee_id.
      const theirs = new Set(assignees.filter((a) => Number(a.user_id) === id).map((a) => Number(a.task_id)));
      const every = rows.filter((r) => theirs.has(Number(r.id)) || Number(r.assignee_id) === id);
      const all = every.filter((r) => !listedBefore.has(Number(r.id)));
      const shared = every.length - all.length;
      const assigned = wantsFinished(args) ? all : all.filter((r) => !isFinished(r) && !tested.has(Number(r.id)));
      for (const r of all) listedBefore.add(Number(r.id));
      const done = all.filter(isFinished).length;
      const waiting = all.filter((r) => tested.has(Number(r.id))).length;
      const skipped = (wantsFinished(args) ? "" : leftOut(done) + (waiting ? `\n(${waiting} waiting for someone to test your work, left out)` : "")) + (shared ? `\n(${shared} more also assigned to you, see above)` : "");
      if (!assigned.length) return `Nothing ${shared ? "else " : ""}${all.length ? "unfinished " : ""}is assigned to ${title}.${skipped}`;
      return boards.map((b) => {
        const own = assigned.filter((r) => Number(r.channel_id) === b.id);
        return own.length ? `#${channelPath(b)}:\n${own.map(line).join("\n")}${noteOnce(b.id)}` : "";
      }).filter(Boolean).join("\n\n") + skipped;
    };
    const noteOnce = (id: number) => {
      const note = notes.get(id) ?? "";
      notes.delete(id);
      return note;
    };
    if (people.length === 1) return listFor(context.bot.id, "you");
    return people.map(({ id, title }) => `Assigned to ${title}:\n${listFor(id, title)}`).join("\n\n");
  },
}, {
  name: "tasks_read",
  description: `Reads one task or issue (found by its title): its board, column or status, description, newest comments, and where the work is done. ${anyBoard}`,
  args: { channel: "string", task: "string" },
  permissions: ["read:tasks"], channelType: "tasks",
  async run(context, args) {
    const { channel, columns, task } = await taskFor(context, args);
    const [row] = await context.read("tasks", "tasks_tasks", { id: task.id });
    const about = decodeEmoji(String((task.issue ? row?.steps : row?.notes) ?? "")).trim();
    const comments = (await context.read("tasks", "tasks_comments", { task_id: task.id })).filter((c) => c.deleted !== true)
      .sort((a, b) => Number(a.id) - Number(b.id));
    const where = task.issue ? `issue, ${statusLabel(task.status)}` : columns.find((c) => c.id === task.column)?.name ?? "task";
    const left = comments.length - readComments;
    return [
      `${task.title} (${where})`, about,
      left > 0 ? `(${left} older comments left out)` : "",
      ...comments.slice(-readComments).map((c) => `${context.member(Number(c.author_id)).displayName}, ${String(c.created_at ?? "").slice(0, 10)}: ${decodeEmoji(String(c.body ?? ""))}`),
      `Board: ${channelPath(channel)}${await workNote(context, channel.id)}`,
    ].filter(Boolean).join("\n");
  },
}, {
  name: "tasks_comment",
  description: "Comments on a task or issue (found by its title). mention links something of the channel the board is connected to, such as the "
    + "commit that did the work: the start of its sha or words of its message (empty for none). " + anyBoard,
  args: { channel: "string", task: "string", text: "string", mention: "string" },
  permissions: ["read:tasks", "write:tasks"], channelType: "tasks",
  async run(context, args) {
    const { channel, task } = await taskFor(context, args);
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
  const { channel, task } = await taskFor(context, args);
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
