// What members do in a tasks channel, as plain table reads and writes (decision 0058): the checks here run on the
// device making the change. Deleting only hides tasks, tags and columns, so undo brings them back with the same ids;
// archived tasks (archived_at set) are off the board but kept with their old position. Issues are tasks with kind
// "issue": a severity and a status instead of a column. Each change writes a tasks_history row (field names:
// column, status, severity, title, notes, steps, assignee, tag, depends_on, blocks, kind). Tasks from before 0.3.0
// name one person in assignee_id: it still counts, and moves into tasks_assignees when the task's assignees change.
import { readJson, writeJson } from "../../../core/storage";
import { rowTime } from "../../../core/time";
import type { Accessor } from "solid-js";
import { ShownError, type PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { decodeEmoji, encodeEmoji } from "../../../markdown/emoji";
import type { ReactionSummary } from "../../../ui/Reactions";
import { tagColorFor, tagColors, tagNameOf } from "../../../ui/tagColors";
import { Changes } from "../../batch";
import { createLive } from "../../live";

export const tables = {
  columns: "tasks_columns", tasks: "tasks_tasks", tags: "tasks_tags", taskTags: "tasks_task_tags", assignees: "tasks_assignees",
  comments: "tasks_comments", reactions: "tasks_reactions", dependencies: "tasks_dependencies", history: "tasks_history",
  connections: "tasks_connections",
} as const;
export const defaultColumns: [name: string, isDone: boolean][] = [["To do", false], ["Doing", false], ["Done", true]];
// Done tasks a done column keeps on the board; older ones are archived. A column's keep_done overrides it, 0 keeps all.
export const defaultKeepDone = 20;
export { tagColors };

export interface Column {
  id: number;
  name: string;
  isDone: boolean;
  // Done tasks kept on the board; older ones are archived. 0 keeps all.
  keepDone: number;
}

export interface Tag {
  id: number;
  name: string;
  color: string;
}

export type Severity = "none" | "low" | "medium" | "high" | "severe";
export type IssueStatus = "triage" | "in_progress" | "needs_testing" | "resolved";

export const severities: { value: Severity; label: string }[] = [
  { value: "none", label: "None" }, { value: "low", label: "Low" }, { value: "medium", label: "Medium" },
  { value: "high", label: "High" }, { value: "severe", label: "Severe" },
];
export const issueStatuses: { value: IssueStatus; label: string }[] = [
  { value: "triage", label: "Triage" }, { value: "in_progress", label: "In progress" },
  { value: "needs_testing", label: "Needs testing" }, { value: "resolved", label: "Resolved" },
];
export const severityLabel = (s: string) => severities.find((x) => x.value === s)?.label ?? s;
export const statusLabel = (s: string) => issueStatuses.find((x) => x.value === s)?.label ?? s;

export interface Task {
  id: number;
  kind: "task" | "issue";
  // Issues are in no column (columnId 0) and have a severity and a status.
  severity: Severity;
  status: IssueStatus;
  // Ids of the tasks and issues this one waits for, and of those waiting for this one.
  dependsOn: number[];
  blocks: number[];
  columnId: number;
  title: string;
  notes: string;
  // How to make an issue happen again (markdown); empty for tasks.
  steps: string;
  assigneeIds: number[];
  authorId: number;
  createdAt: string;
  updatedAt: string;
  doneAt: string | null;
  archivedAt: string | null;
  tagIds: number[];
  commentCount: number;
  lastComment: { authorId: number; body: string; createdAt: string } | null;
  reactions: ReactionSummary[];
}

export interface Board {
  columns: Column[];
  tags: Tag[];
  tasks: Task[];
  issues: Task[];
  // How many tasks are archived (off the board).
  archived: number;
  archivedIssues: number;
}

export interface Comment {
  id: number;
  authorId: number;
  body: string;
  createdAt: string;
  editedAt: string | null;
}

type Raw = Record<string, ApiValue>;
type RawTask = Raw & { last_comment?: { author_id: number; body: string; created_at: string } | null; tag_ids: number[]; assignee_ids?: number[]; depends_on?: number[]; blocks?: number[]; reactions: ReactionSummary[] };

export function toTask(row: RawTask): Task {
  return {
    id: Number(row.id),
    kind: row.kind === "issue" ? "issue" : "task",
    severity: (row.severity as Severity) || "none",
    status: (row.status as IssueStatus) || "triage",
    dependsOn: (row.depends_on ?? []).map(Number),
    blocks: (row.blocks ?? []).map(Number),
    columnId: Number(row.column_id) || 0,
    title: decodeEmoji(String(row.title ?? "")),
    notes: String(row.notes ?? ""),
    steps: String(row.steps ?? ""),
    assigneeIds: (row.assignee_ids ?? []).map(Number),
    authorId: Number(row.author_id),
    createdAt: rowTime(row),
    updatedAt: row.updated_at ? String(row.updated_at) : rowTime(row),
    doneAt: row.done_at ? String(row.done_at) : null,
    archivedAt: row.archived_at ? String(row.archived_at) : null,
    tagIds: (row.tag_ids ?? []).map(Number),
    commentCount: Number(row.comment_count ?? 0),
    lastComment: row.last_comment
      ? { authorId: Number(row.last_comment.author_id), body: String(row.last_comment.body ?? ""), createdAt: String(row.last_comment.created_at) }
      : null,
    reactions: row.reactions ?? [],
  };
}

const live = (row: Raw) => row.deleted !== true;
const onBoard = (row: Raw) => live(row) && !row.archived_at;
const isIssue = (row: Raw) => row.kind === "issue";
const byPosition = (a: Raw, b: Raw) => Number(a.position) - Number(b.position) || Number(a.id) - Number(b.id);
const now = () => new Date().toISOString();
const severityValues = new Set(severities.map((s) => s.value));
const statusValues = new Set(issueStatuses.map((s) => s.value));

function groupBy(rows: Raw[], key: string): Map<number, Raw[]> {
  const out = new Map<number, Raw[]>();
  for (const row of rows) {
    const id = Number(row[key]);
    (out.get(id) ?? out.set(id, []).get(id)!).push(row);
  }
  return out;
}

async function one(api: PluginClient, table: string, id: number, what: string): Promise<Raw> {
  const [row] = await api.read(table, { id });
  if (!row) throw new ShownError(`That ${what} no longer exists.`);
  return row;
}

// A board's columns in order. A board nobody set up gets the default ones, when this member may make them.
export async function columnsOf(api: PluginClient, channelId: number): Promise<Raw[]> {
  let rows = await api.read(tables.columns, { channel_id: channelId });
  if (rows.length === 0) {
    const changes = new Changes();
    defaultColumns.forEach(([name, isDone], position) =>
      changes.insert(tables.columns, { channel_id: channelId, name, position, is_done: isDone, deleted: false }));
    if (!(await changes.send(api).then(() => true, () => false))) return [];
    rows = await api.read(tables.columns, { channel_id: channelId });
  }
  return rows.filter(live).sort(byPosition);
}

// Tasks with what the board shows of them: tags, assignees, dependencies, comments and reactions.
async function detailsOf(api: PluginClient, rows: Raw[]): Promise<Task[]> {
  if (rows.length === 0) return [];
  const [reactions, assignees, taskTags, dependencies, comments, tags, tasks] = await Promise.all([
    api.read(tables.reactions), api.read(tables.assignees), api.read(tables.taskTags), api.read(tables.dependencies),
    api.read(tables.comments), api.read(tables.tags), api.read(tables.tasks, { channel_id: Number(rows[0].channel_id) }),
  ]);
  const reactionsOf = groupBy(reactions, "task_id");
  const assigneesOf = groupBy(assignees, "task_id");
  const tagsOf = groupBy(taskTags, "task_id");
  const dependenciesOf = groupBy(dependencies, "task_id");
  const dependentsOf = groupBy(dependencies, "depends_on_id");
  const commentsOf = groupBy(comments.filter(live), "task_id");
  const liveTasks = new Set(tasks.filter(live).map((t) => Number(t.id)));
  const liveTags = new Set(tags.filter(live).map((t) => Number(t.id)));
  return rows.map((row) => {
    const id = Number(row.id);
    const codes = new Map<string, number[]>();
    for (const r of reactionsOf.get(id) ?? []) codes.set(String(r.code), [...(codes.get(String(r.code)) ?? []), Number(r.user_id)]);
    const people = (assigneesOf.get(id) ?? []).map((a) => Number(a.user_id));
    if (row.assignee_id != null && !people.includes(Number(row.assignee_id))) people.unshift(Number(row.assignee_id));
    const said = commentsOf.get(id) ?? [];
    const last = said.reduce<Raw | null>((found, c) => (!found || rowTime(c) >= rowTime(found) ? c : found), null);
    return toTask({
      ...row,
      assignee_ids: people,
      depends_on: (dependenciesOf.get(id) ?? []).map((d) => Number(d.depends_on_id)).filter((t) => liveTasks.has(t)),
      blocks: (dependentsOf.get(id) ?? []).map((d) => Number(d.task_id)).filter((t) => liveTasks.has(t)),
      tag_ids: (tagsOf.get(id) ?? []).map((t) => Number(t.tag_id)).filter((t) => liveTags.has(t)),
      comment_count: said.length,
      last_comment: last ? { author_id: Number(last.author_id), body: String(last.body ?? ""), created_at: rowTime(last) } : null,
      reactions: [...codes].map(([code, users]) => ({ code, count: users.length, users })),
    } as unknown as RawTask);
  });
}

export async function loadBoard(api: PluginClient, channelId: number): Promise<Board> {
  const [columns, rows, tags] = await Promise.all([
    columnsOf(api, channelId), api.read(tables.tasks, { channel_id: channelId }), api.read(tables.tags, { channel_id: channelId }),
  ]);
  const columnIds = new Set(columns.map((c) => Number(c.id)));
  const shown = rows.filter((t) => onBoard(t) && !isIssue(t) && columnIds.has(Number(t.column_id)));
  const order = new Map(columns.map((c, i) => [Number(c.id), i]));
  shown.sort((a, b) => order.get(Number(a.column_id))! - order.get(Number(b.column_id))! || byPosition(a, b));
  const archived = rows.filter((t) => live(t) && !!t.archived_at);
  const [tasks, issues] = await Promise.all([detailsOf(api, shown), detailsOf(api, rows.filter((t) => onBoard(t) && isIssue(t)))]);
  return {
    columns: columns.map((c) => ({
      id: Number(c.id), name: String(c.name), isDone: c.is_done === true, keepDone: c.keep_done == null ? defaultKeepDone : Number(c.keep_done),
    })),
    tags: tags.filter(live).sort((a, b) => String(a.name).localeCompare(String(b.name)))
      .map((t) => ({ id: Number(t.id), name: String(t.name), color: String(t.color ?? "") })),
    tasks,
    issues,
    archived: archived.filter((t) => !isIssue(t)).length,
    archivedIssues: archived.filter(isIssue).length,
  };
}

export function createBoard(api: PluginClient, channelId: number) {
  return createLive<Board>(api, { columns: [], tags: [], tasks: [], issues: [], archived: 0, archivedIssues: 0 }, () => channelId,
    () => loadBoard(api, channelId));
}

export function createComments(api: PluginClient, taskId: Accessor<number>) {
  return createLive<Comment[]>(api, [], taskId, async () => (await api.read(tables.comments, { task_id: taskId() })).filter(live)
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((r) => ({ id: Number(r.id), authorId: Number(r.author_id), body: String(r.body ?? ""), createdAt: rowTime(r),
      editedAt: r.edited_at ? String(r.edited_at) : null })));
}

// The channel a board is connected to (the repository its work happens in), by the rows of tasks_connections; null
// without one.
export const connectedId = (rows: Raw[]): number | null => Number(rows.toSorted((a, b) => Number(b.id) - Number(a.id))[0]?.connected_id) || null;

// Connections came with version 1.1.0 of the plugin: a workspace that still has an older one has no table for them.
export function createConnection(api: PluginClient, channelId: number) {
  return createLive<{ connected: number | null }>(api, { connected: null }, () => channelId, async () =>
    ({ connected: connectedId(await api.read(tables.connections, { channel_id: channelId }).catch(() => [])) }));
}

export async function connectChannel(api: PluginClient, channelId: number, connected: number | null): Promise<void> {
  const rows = await api.read(tables.connections, { channel_id: channelId }).catch(() => {
    throw new ShownError("This workspace has an older Tasks plugin. It updates when someone who can manage plugins opens the workspace in the newest app.");
  });
  const changes = new Changes();
  for (const row of rows) changes.delete(tables.connections, { id: Number(row.id) });
  if (connected !== null) changes.insert(tables.connections, { channel_id: channelId, connected_id: connected });
  await changes.send(api);
}

// How many of the newest things the mention picker looks through, on this device.
const mentionCountKey = "mw.tasks.mentionCount";
export const defaultMentionCount = 20;
export const loadMentionCount = () => readJson<number>(mentionCountKey, defaultMentionCount);
export const saveMentionCount = (count: number) => writeJson(mentionCountKey, count);

export interface HistoryEntry {
  id: number;
  actorId: number;
  field: string;
  from: string;
  to: string;
  at: string;
}

// A task's changes, oldest first.
export async function listHistory(api: PluginClient, taskId: number): Promise<HistoryEntry[]> {
  return (await api.read(tables.history, { task_id: taskId })).sort((a, b) => Number(a.id) - Number(b.id))
    .map((r) => ({ id: Number(r.id), actorId: Number(r.actor_id), field: String(r.field), from: String(r.from_value ?? ""),
      to: String(r.to_value ?? ""), at: rowTime(r) }));
}

export const createHistory = (api: PluginClient, taskId: Accessor<number>) =>
  createLive<HistoryEntry[]>(api, [], taskId, () => listHistory(api, taskId()));

export async function getTask(api: PluginClient, id: number): Promise<Task> {
  return (await detailsOf(api, [await one(api, tables.tasks, id, "task")]))[0];
}

// A change's history row (its actor is whoever sends it) and the task's updated_at, in `changes`.
function log(changes: Changes, taskId: number, field: string, from: ApiValue, to: ApiValue) {
  changes.update(tables.tasks, { updated_at: now() }, { id: taskId });
  changes.insert(tables.history, {
    task_id: taskId, field, from_value: from == null ? "" : String(from), to_value: to == null ? "" : String(to), created_at: now(),
  });
}

// Puts a task in a column before another one, or last, and renumbers the column, in `changes`.
async function place(api: PluginClient, changes: Changes, row: Raw, column: Raw, beforeId: number | null) {
  if (Number(column.channel_id) !== Number(row.channel_id)) throw new ShownError("That column is on another board.");
  const order: Raw[] = (await api.read(tables.tasks, { column_id: Number(column.id) })).filter(onBoard).sort(byPosition)
    .filter((t) => Number(t.id) !== Number(row.id));
  const at = beforeId === null ? -1 : order.findIndex((t) => Number(t.id) === beforeId);
  order.splice(at < 0 ? order.length : at, 0, row);
  let wasDone = false;
  if (row.column_id != null && row.done_at != null) {
    const [from] = await api.read(tables.columns, { id: Number(row.column_id) });
    wasDone = from?.is_done === true;
  }
  const doneAt = column.is_done === true ? (wasDone ? row.done_at : now()) : null;
  order.forEach((t, position) => {
    if (Number(t.id) === Number(row.id)) changes.update(tables.tasks, { column_id: Number(column.id), done_at: doneAt, position }, { id: Number(t.id) });
    else if (Number(t.position) !== position) changes.update(tables.tasks, { position }, { id: Number(t.id) });
  });
}

// A done column over its limit archives the tasks done longest ago. Returns their ids.
async function archiveExtra(api: PluginClient, columnId: number): Promise<number[]> {
  const [column] = await api.read(tables.columns, { id: columnId });
  const keep = column?.keep_done == null ? defaultKeepDone : Number(column.keep_done);
  if (!column || column.is_done !== true || keep <= 0) return [];
  const doneAt = (t: Raw) => (t.done_at ? String(t.done_at) : "");
  const extra = (await api.read(tables.tasks, { column_id: columnId })).filter(onBoard)
    .sort((a, b) => doneAt(b).localeCompare(doneAt(a)) || Number(b.id) - Number(a.id)).slice(keep);
  if (!extra.length) return [];
  const changes = new Changes();
  const at = now();
  for (const t of extra) changes.update(tables.tasks, { archived_at: at }, { id: Number(t.id) });
  await changes.send(api);
  return extra.map((t) => Number(t.id));
}

function checkTitle(title: string) {
  if (!title.trim()) throw new ShownError("A task needs a title.");
}

// Calls that can fill a done column return the tasks they archived.
type Archived = { archived: number[] };

// At the end of a column, the first one by default.
export async function addTask(api: PluginClient, channelId: number, title: string, columnId: number | null): Promise<{ id: number } & Archived> {
  checkTitle(title);
  const column = columnId === null ? (await columnsOf(api, channelId))[0] : await one(api, tables.columns, columnId, "column");
  if (!column) throw new ShownError("This board has no columns.");
  const position = (await api.read(tables.tasks, { column_id: Number(column.id) })).filter(onBoard).length;
  const id = await api.insert(tables.tasks, {
    channel_id: channelId, column_id: Number(column.id), title: encodeEmoji(title), notes: "", position, assignee_id: null,
    created_at: now(), done_at: column.is_done === true ? now() : null, deleted: false, kind: "task",
  });
  return { id, archived: await archiveExtra(api, Number(column.id)) };
}

// In triage, in no column.
export async function addIssue(api: PluginClient, channelId: number, issue: NewIssue): Promise<{ id: number }> {
  checkTitle(issue.title);
  if (!severityValues.has(issue.severity)) throw new ShownError("Unknown severity.");
  return { id: await api.insert(tables.tasks, {
    channel_id: channelId, column_id: null, title: encodeEmoji(issue.title), notes: "", position: 0, assignee_id: null,
    created_at: now(), done_at: null, deleted: false, kind: "issue", severity: issue.severity, status: "triage", steps: encodeEmoji(issue.steps),
  }) };
}
export type NewIssue = { title: string; severity: Severity; steps: string };

async function issueRow(api: PluginClient, id: number): Promise<Raw> {
  const row = await one(api, tables.tasks, id, "issue");
  if (!isIssue(row)) throw new ShownError("That is a task, not an issue.");
  return row;
}

export async function setStatus(api: PluginClient, id: number, status: IssueStatus): Promise<{ changed: boolean }> {
  const row = await issueRow(api, id);
  if (!statusValues.has(status)) throw new ShownError("Unknown status.");
  if (row.status === status) return { changed: false };
  const changes = new Changes();
  changes.update(tables.tasks, { status, done_at: status === "resolved" ? now() : null }, { id });
  log(changes, id, "status", row.status ?? "triage", status);
  await changes.send(api);
  return { changed: true };
}

export async function setSeverity(api: PluginClient, id: number, severity: Severity): Promise<{ changed: boolean }> {
  const row = await issueRow(api, id);
  if (!severityValues.has(severity)) throw new ShownError("Unknown severity.");
  if (row.severity === severity) return { changed: false };
  const changes = new Changes();
  changes.update(tables.tasks, { severity }, { id });
  log(changes, id, "severity", row.severity ?? "none", severity);
  await changes.send(api);
  return { changed: true };
}

// A task to an issue (triage, severity none unless kept), or an issue to a task (the given column, else the first open one).
export async function convertTask(api: PluginClient, id: number, kind: Task["kind"],
  keep: { columnId?: number | null; severity?: Severity; status?: IssueStatus } = {}): Promise<{ changed: boolean }> {
  const row = await one(api, tables.tasks, id, "task");
  if (row.archived_at) throw new ShownError("Restore the task from the archive first.");
  if ((kind === "issue") === isIssue(row)) return { changed: false };
  const changes = new Changes();
  if (kind === "issue") {
    const status = keep.status ?? "triage";
    const severity = keep.severity ?? "none";
    if (!statusValues.has(status)) throw new ShownError("Unknown status.");
    if (!severityValues.has(severity)) throw new ShownError("Unknown severity.");
    changes.update(tables.tasks, { kind: "issue", column_id: null, severity, status, done_at: status === "resolved" ? now() : null }, { id });
  } else {
    const columns = await columnsOf(api, Number(row.channel_id));
    const column = keep.columnId != null ? await one(api, tables.columns, keep.columnId, "column") : columns.find((c) => c.is_done !== true) ?? columns[0];
    changes.update(tables.tasks, { kind: "task", severity: null, status: null }, { id });
    await place(api, changes, { ...row, column_id: null, done_at: null }, column, null);
  }
  log(changes, id, "kind", isIssue(row) ? "issue" : "task", kind);
  await changes.send(api);
  return { changed: true };
}

// Whether following "depends on" from `from` reaches `target`.
function reaches(dependencies: Raw[], from: number, target: number): boolean {
  const next = groupBy(dependencies, "task_id");
  const seen = new Set<number>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of next.get(id) ?? []) stack.push(Number(d.depends_on_id));
  }
  return false;
}

// Makes a task depend on another one of the same board, or removes that.
export async function setDependency(api: PluginClient, id: number, dependsOnId: number, depends: boolean): Promise<{ changed: boolean }> {
  const [row, other] = await Promise.all([one(api, tables.tasks, id, "task"), one(api, tables.tasks, dependsOnId, "task")]);
  if (Number(row.channel_id) !== Number(other.channel_id)) throw new ShownError("That task is on another board.");
  const link = { task_id: id, depends_on_id: dependsOnId };
  const has = (await api.read(tables.dependencies, link)).length > 0;
  if (depends === has) return { changed: false };
  const changes = new Changes();
  if (has) changes.delete(tables.dependencies, link);
  else {
    if (id === dependsOnId) throw new ShownError("A task can't depend on itself.");
    if (reaches(await api.read(tables.dependencies), dependsOnId, id)) throw new ShownError("That would make the tasks wait for each other.");
    changes.insert(tables.dependencies, link);
  }
  log(changes, id, "depends_on", has ? dependsOnId : null, has ? null : dependsOnId);
  log(changes, dependsOnId, "blocks", has ? id : null, has ? null : id);
  await changes.send(api);
  return { changed: true };
}

export async function editTask(api: PluginClient, task: Pick<Task, "id" | "title" | "notes">): Promise<void> {
  checkTitle(task.title);
  const row = await one(api, tables.tasks, task.id, "task");
  const title = encodeEmoji(task.title);
  const notes = encodeEmoji(task.notes);
  const changes = new Changes();
  if (title !== row.title) log(changes, task.id, "title", row.title, title);
  if (notes !== (row.notes ?? "")) log(changes, task.id, "notes", null, null);
  changes.update(tables.tasks, { title, notes }, { id: task.id });
  await changes.send(api);
}

// Assigns a member to a task, or takes them off it.
export async function assignTask(api: PluginClient, taskId: number, userId: number, assigned: boolean): Promise<{ changed: boolean }> {
  const row = await one(api, tables.tasks, taskId, "task");
  const people = (await api.read(tables.assignees, { task_id: taskId })).map((a) => Number(a.user_id));
  const changes = new Changes();
  if (row.assignee_id != null) {
    if (!people.includes(Number(row.assignee_id))) changes.insert(tables.assignees, { task_id: taskId, user_id: Number(row.assignee_id) });
    people.push(Number(row.assignee_id));
    changes.update(tables.tasks, { assignee_id: null }, { id: taskId });
  }
  const has = people.includes(userId);
  if (assigned === has) {
    await changes.send(api);
    return { changed: false };
  }
  if (has) changes.delete(tables.assignees, { task_id: taskId, user_id: userId });
  else changes.insert(tables.assignees, { task_id: taskId, user_id: userId });
  log(changes, taskId, "assignee", has ? userId : null, has ? null : userId);
  await changes.send(api);
  return { changed: true };
}

// To a column, before another task or to the end.
export async function moveTask(api: PluginClient, id: number, columnId: number, beforeId: number | null): Promise<Archived> {
  const row = await one(api, tables.tasks, id, "task");
  if (isIssue(row)) throw new ShownError("Issues are not in a column.");
  const column = await one(api, tables.columns, columnId, "column");
  const changes = new Changes();
  await place(api, changes, row, column, beforeId);
  if (Number(row.column_id) !== columnId) {
    const [from] = await api.read(tables.columns, { id: Number(row.column_id) });
    log(changes, id, "column", from?.name ?? "", column.name);
  }
  await changes.send(api);
  return { archived: await archiveExtra(api, columnId) };
}

// How long nodes keep the images of a deleted task, so it can be restored with them.
const keepImagesMs = 30 * 24 * 60 * 60 * 1000;
// `content_until` (p2p/contentHold.ts) came with version 3 of the plugin: a workspace that still has an older one can't
// say how long images stay, and its nodes keep none of a deleted task's.
const canHoldImages = (row: Raw) => Object.hasOwn(row, "content_until");

// A time that has passed on every device, whatever its clock says.
const longAgo = new Date(0).toISOString();

// Its images stay for `keepImagesMs`, or go now: from the nodes and every member's device.
export async function removeTask(api: PluginClient, id: number, withImages = false): Promise<void> {
  const row = await one(api, tables.tasks, id, "task");
  const until = withImages ? longAgo : new Date(Date.now() + keepImagesMs).toISOString();
  await api.update(tables.tasks, { deleted: true, ...(canHoldImages(row) && { content_until: until }) }, { id: Number(row.id) });
}

// How many images its text and comments show, 0 where they can't be deleted with it (see `canHoldImages`).
export async function countImages(api: PluginClient, id: number): Promise<number> {
  const row = await one(api, tables.tasks, id, "task");
  if (!canHoldImages(row)) return 0;
  const comments = (await api.read(tables.comments, { task_id: id })).filter(live);
  const texts = [row.notes, row.steps, ...comments.map((c) => c.body)];
  return new Set(texts.flatMap((text) => String(text ?? "").match(/mwc:[a-f0-9]{64}/g) ?? [])).size;
}

export async function addColumn(api: PluginClient, channelId: number, name: string): Promise<{ id: number }> {
  if (!name.trim()) throw new ShownError("A column needs a name.");
  const position = (await columnsOf(api, channelId)).length;
  return { id: await api.insert(tables.columns, { channel_id: channelId, name: encodeEmoji(name), position, is_done: false, deleted: false }) };
}

// Renames a column and sets whether its tasks count as done.
export async function editColumn(api: PluginClient, column: Column): Promise<Archived> {
  const row = await one(api, tables.columns, column.id, "column");
  if (!column.name.trim()) throw new ShownError("A column needs a name.");
  const changes = new Changes();
  if (column.isDone !== (row.is_done === true))
    for (const t of (await api.read(tables.tasks, { column_id: column.id })).filter(onBoard))
      changes.update(tables.tasks, { done_at: column.isDone ? now() : null }, { id: Number(t.id) });
  changes.update(tables.columns, { name: encodeEmoji(column.name), is_done: column.isDone }, { id: column.id });
  await changes.send(api);
  return { archived: await archiveExtra(api, column.id) };
}

// How many done tasks a done column keeps on the board (0: all); archives the extra.
export async function setKeepDone(api: PluginClient, columnId: number, keep: number): Promise<Archived> {
  if (!Number.isInteger(keep) || keep < 0) throw new ShownError("Keep 0 or more done tasks.");
  await api.update(tables.columns, { keep_done: keep }, { id: Number((await one(api, tables.columns, columnId, "column")).id) });
  return { archived: await archiveExtra(api, columnId) };
}

// Before another column, or to the end.
export async function moveColumn(api: PluginClient, id: number, beforeId: number | null): Promise<void> {
  const row = await one(api, tables.columns, id, "column");
  const order = (await columnsOf(api, Number(row.channel_id))).filter((c) => Number(c.id) !== id);
  const at = beforeId === null ? -1 : order.findIndex((c) => Number(c.id) === beforeId);
  order.splice(at < 0 ? order.length : at, 0, row);
  const changes = new Changes();
  order.forEach((c, position) => Number(c.position) !== position && changes.update(tables.columns, { position }, { id: Number(c.id) }));
  await changes.send(api);
}

// Its tasks move to the end of the first other column.
export async function removeColumn(api: PluginClient, id: number): Promise<void> {
  const row = await one(api, tables.columns, id, "column");
  const other = (await columnsOf(api, Number(row.channel_id))).find((c) => Number(c.id) !== id);
  if (!other) throw new ShownError("A board needs at least one column.");
  const changes = new Changes();
  const moving = (await api.read(tables.tasks, { column_id: id })).filter(onBoard).sort(byPosition);
  const start = (await api.read(tables.tasks, { column_id: Number(other.id) })).filter(onBoard).length;
  const doneAt = other.is_done === true ? now() : null;
  moving.forEach((t, i) => changes.update(tables.tasks, {
    column_id: Number(other.id), position: start + i, done_at: other.is_done === true && row.is_done === true ? t.done_at : doneAt,
  }, { id: Number(t.id) }));
  changes.update(tables.columns, { deleted: true }, { id });
  await changes.send(api);
}

const tagName = (name: string) => {
  const n = tagNameOf(name);
  if (!n) throw new ShownError("Tag names are a-z, digits and '-', up to 32 characters.");
  return n;
};
const colorFor = tagColorFor;
const liveTags = async (api: PluginClient, channelId: number) => (await api.read(tables.tags, { channel_id: channelId })).filter(live);

export async function addTag(api: PluginClient, channelId: number, name: string): Promise<{ id: number }> {
  const tag = tagName(name);
  if ((await liveTags(api, channelId)).some((t) => t.name === tag)) throw new ShownError(`#${tag} already exists.`);
  return { id: await api.insert(tables.tags, { channel_id: channelId, name: tag, color: colorFor(tag), deleted: false }) };
}

export async function editTag(api: PluginClient, tag: Tag): Promise<void> {
  const row = await one(api, tables.tags, tag.id, "tag");
  const name = tagName(tag.name);
  if ((await liveTags(api, Number(row.channel_id))).some((t) => t.name === name && Number(t.id) !== tag.id)) throw new ShownError(`#${name} already exists.`);
  await api.update(tables.tags, { name, color: tag.color }, { id: tag.id });
}

// Deleting a tag takes it off every task; restoring puts it back on them.
export async function removeTag(api: PluginClient, id: number): Promise<void> {
  await api.update(tables.tags, { deleted: true }, { id: Number((await one(api, tables.tags, id, "tag")).id) });
}

// Puts a tag on a task, or takes it off.
export async function tagTask(api: PluginClient, taskId: number, tagId: number): Promise<{ added: boolean }> {
  const [row, tag] = await Promise.all([one(api, tables.tasks, taskId, "task"), one(api, tables.tags, tagId, "tag")]);
  if (Number(tag.channel_id) !== Number(row.channel_id)) throw new ShownError("That tag is on another board.");
  const link = { task_id: taskId, tag_id: tagId };
  const has = (await api.read(tables.taskTags, link)).length > 0;
  const changes = new Changes();
  if (has) changes.delete(tables.taskTags, link);
  else changes.insert(tables.taskTags, link);
  log(changes, taskId, "tag", has ? tag.name : null, has ? null : tag.name);
  await changes.send(api);
  return { added: !has };
}

export async function addComment(api: PluginClient, taskId: number, body: string): Promise<{ id: number }> {
  if (!body.trim()) throw new ShownError("A comment needs some text.");
  await one(api, tables.tasks, taskId, "task");
  const changes = new Changes();
  changes.update(tables.tasks, { updated_at: now() }, { id: taskId });
  const comment = changes.insert(tables.comments, { task_id: taskId, body: encodeEmoji(body), created_at: now(), deleted: false });
  return { id: (await changes.send(api))[comment.$id]! };
}

export async function editComment(api: PluginClient, id: number, body: string): Promise<void> {
  if (!body.trim()) throw new ShownError("A comment needs some text.");
  await api.update(tables.comments, { body: encodeEmoji(body), edited_at: now() }, { id: Number((await one(api, tables.comments, id, "comment")).id) });
}

// Other people's comments need Manage messages, which the workspace's policy checks.
export async function removeComment(api: PluginClient, id: number): Promise<void> {
  await api.update(tables.comments, { deleted: true }, { id: Number((await one(api, tables.comments, id, "comment")).id) });
}

// Toggles `me`'s reaction on a task.
export async function reactToTask(api: PluginClient, me: number, taskId: number, code: string): Promise<{ added: boolean }> {
  await one(api, tables.tasks, taskId, "task");
  const mine = { task_id: taskId, user_id: me, code };
  if ((await api.read(tables.reactions, mine)).length) {
    await api.delete(tables.reactions, mine);
    return { added: false };
  }
  await api.insert(tables.reactions, { task_id: taskId, code });
  return { added: true };
}

// Tags show only these on the board, for this session.
const filters = new Map<number, number[]>();
// "Auto assign self" per tasks channel, kept on this device.
const autoAssignKey = (workspaceId: string, channelId: number) => `mw.tasks.autoAssign.${workspaceId}:${channelId}`;
export const loadAutoAssign = (workspaceId: string, channelId: number) => readJson<boolean>(autoAssignKey(workspaceId, channelId), false);
export const saveAutoAssign = (workspaceId: string, channelId: number, on: boolean) => writeJson(autoAssignKey(workspaceId, channelId), on);

// Columns folded to their title, per tasks channel, kept on this device.
const collapsedKey = (workspaceId: string, channelId: number) => `mw.tasks.collapsed.${workspaceId}:${channelId}`;
export const loadCollapsed = (workspaceId: string, channelId: number) => new Set(readJson<number[]>(collapsedKey(workspaceId, channelId), []));
export const saveCollapsed = (workspaceId: string, channelId: number, ids: Set<number>) => writeJson(collapsedKey(workspaceId, channelId), [...ids]);

// Task view or issue view, per tasks channel, kept on this device.
const modeKey = (workspaceId: string, channelId: number) => `mw.tasks.mode.${workspaceId}:${channelId}`;
export const loadMode = (workspaceId: string, channelId: number) => readJson<"tasks" | "issues">(modeKey(workspaceId, channelId), "tasks");
export const saveMode = (workspaceId: string, channelId: number, mode: "tasks" | "issues") => writeJson(modeKey(workspaceId, channelId), mode);

export const savedFilter = (channelId: number) => filters.get(channelId) ?? [];
export const saveFilter = (channelId: number, tagIds: number[]) => filters.set(channelId, tagIds);

export async function setSteps(api: PluginClient, id: number, steps: string): Promise<void> {
  const row = await issueRow(api, id).catch(() => {
    throw new ShownError("Only issues have a problem description.");
  });
  const text = encodeEmoji(steps);
  if (text === String(row.steps ?? "")) return;
  const changes = new Changes();
  log(changes, id, "steps", null, null);
  changes.update(tables.tasks, { steps: text }, { id });
  await changes.send(api);
}

// Where it was (the first column if its column is gone).
export async function restoreTask(api: PluginClient, id: number): Promise<void> {
  const row = await one(api, tables.tasks, id, "task");
  if (live(row)) return;
  const changes = new Changes();
  changes.update(tables.tasks, { deleted: false, ...(canHoldImages(row) && { content_until: null }) }, { id });
  if (!isIssue(row) && !row.archived_at) await backOnBoard(api, changes, row);
  await changes.send(api);
}

// A task back in its column at its old position, or in the first column if that one is gone.
async function backOnBoard(api: PluginClient, changes: Changes, row: Raw, fresh = false) {
  const [own] = row.column_id == null ? [] : await api.read(tables.columns, { id: Number(row.column_id) });
  const home = own && live(own) ? own : (await columnsOf(api, Number(row.channel_id)))[0];
  const others = (await api.read(tables.tasks, { column_id: Number(home.id) })).filter((t) => onBoard(t) && Number(t.id) !== Number(row.id)).sort(byPosition);
  await place(api, changes, own && live(own) ? row : { ...row, column_id: null }, home, Number(others[Number(row.position)]?.id ?? 0) || null);
  if (fresh && home.is_done === true) changes.update(tables.tasks, { done_at: now() }, { id: Number(row.id) });
}

export async function restoreTag(api: PluginClient, id: number): Promise<void> {
  const row = await one(api, tables.tags, id, "tag");
  if ((await liveTags(api, Number(row.channel_id))).some((t) => t.name === row.name)) throw new ShownError(`#${row.name} exists again; rename it first.`);
  await api.update(tables.tags, { deleted: false }, { id });
}

// Empty, where it was.
export async function restoreColumn(api: PluginClient, id: number): Promise<void> {
  await api.update(tables.columns, { deleted: false }, { id: Number((await one(api, tables.columns, id, "column")).id) });
}

// Takes a task, or a resolved issue, off the board into the archive.
export async function archiveTask(api: PluginClient, id: number): Promise<void> {
  const row = await one(api, tables.tasks, id, "task");
  if (!onBoard(row) || (isIssue(row) && row.status !== "resolved")) return;
  await api.update(tables.tasks, { archived_at: now() }, { id });
}

// `fresh`: a task restored into a done column counts as done now, so it isn't the first to be archived again.
export async function unarchiveTask(api: PluginClient, id: number, fresh: boolean): Promise<void> {
  const row = await one(api, tables.tasks, id, "task");
  if (!live(row) || !row.archived_at) return;
  const changes = new Changes();
  changes.update(tables.tasks, { archived_at: null, updated_at: now() }, { id });
  if (!isIssue(row)) await backOnBoard(api, changes, row, fresh);
  await changes.send(api);
}

export const archivePage = 50;

// A board's archived tasks matching `query`, last archived first, `pages` pages of them.
export async function listArchived(api: PluginClient, channelId: number, kind: "task" | "issue", query: string, count: number): Promise<{ tasks: Task[]; total: number }> {
  const q = encodeEmoji(query.trim()).toLowerCase();
  const found = (await api.read(tables.tasks, { channel_id: channelId }))
    .filter((t) => live(t) && !!t.archived_at && isIssue(t) === (kind === "issue") && (!q || String(t.title).toLowerCase().includes(q)))
    .sort((a, b) => String(b.archived_at).localeCompare(String(a.archived_at)) || Number(b.id) - Number(a.id));
  return { tasks: await detailsOf(api, found.slice(0, count)), total: found.length };
}

export const createArchive = (api: PluginClient, channelId: number, kind: "task" | "issue", query: Accessor<string>, pages: Accessor<number>) =>
  createLive<{ tasks: Task[]; total: number }>(api, { tasks: [], total: 0 }, () => [query(), pages()],
    () => listArchived(api, channelId, kind, query(), pages() * archivePage));

// A task in a done column, or a resolved issue.
export const isFinished = (board: Pick<Board, "columns">, task: Task) =>
  task.kind === "issue" ? task.status === "resolved" : board.columns.find((c) => c.id === task.columnId)?.isDone === true;

// The unfinished tasks and issues `task` waits for, also through them, nearest first.
export function unfinishedDependencies(board: Board, task: Task): Task[] {
  const byId = new Map([...board.tasks, ...board.issues].map((t) => [t.id, t]));
  const found: Task[] = [];
  const seen = new Set([task.id]);
  const queue = [...task.dependsOn];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    const other = byId.get(id);
    if (!other || seen.has(id)) continue;
    seen.add(id);
    if (!isFinished(board, other)) found.push(other);
    queue.push(...other.dependsOn);
  }
  return found;
}

// How many of the tasks and issues `task` waits for are not finished yet.
export const openDependencies = (board: Board, task: Task) =>
  task.dependsOn.filter((id) => {
    const found = [...board.tasks, ...board.issues].find((t) => t.id === id);
    return found && !isFinished(board, found);
  }).length;
