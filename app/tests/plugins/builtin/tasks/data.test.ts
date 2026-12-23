// Task boards, issues, dependencies and history through the plugin's plain writes.
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import { packagedTables } from "../../../../src/system/packaged";
import tasksManifest from "../../../../src/plugins/builtin/tasks/manifest.json";
import type { ClientPlugin, PluginManifest } from "../../../../src/plugins/types";
import { tasks } from "../../../../src/system/tasks";
import {
  addComment, connectChannel, connectedId, countImages, addIssue, addTag, addTask, assignTask, editComment, getTask, removeColumn, removeComment, removeTag, restoreTag, tagTask, convertTask, editTask, listArchived, listHistory, loadBoard, moveTask, reactToTask, removeTask,
  restoreTask, setDependency, setKeepDone, setSeverity, setStatus, tables, unarchiveTask,
} from "../../../../src/plugins/builtin/tasks/data";

function setup() {
  const backend = new MockBackend();
  backend.load(tasks);
  const api = new ApiClient(new MockTransport(backend)).plugin("tasks");
  return { api, board: () => loadBoard(api, 1) };
}

const issue = (title: string) => ({ title, severity: "none" as const, steps: "" });

describe("tasks archive", () => {
  it("archives the extra done tasks when a done column passes its limit, and brings them back", async () => {
    const { api, board } = setup();
    const done = (await board()).columns.find((c) => c.isDone)!;
    await setKeepDone(api, done.id, 2);
    const ids: number[] = [];
    for (const title of ["a", "b", "c"]) ids.push((await addTask(api, 1, title, null)).id);
    await moveTask(api, ids[0], done.id, null);
    await moveTask(api, ids[1], done.id, null);
    const moved = await moveTask(api, ids[2], done.id, null);
    expect(moved.archived).toHaveLength(1);

    const after = await board();
    expect(after.tasks.filter((t) => t.columnId === done.id)).toHaveLength(2);
    expect(after.archived).toBe(1);
    const archived = await listArchived(api, 1, "task", "", 50);
    expect(archived.total).toBe(1);
    expect(archived.tasks[0].id).toBe(moved.archived[0]);

    await unarchiveTask(api, moved.archived[0], true);
    expect((await board()).archived).toBe(0);
    expect((await board()).tasks.filter((t) => t.columnId === done.id)).toHaveLength(3);
  });

  it("keeps every done task with a limit of 0", async () => {
    const { api, board } = setup();
    const done = (await board()).columns.find((c) => c.isDone)!;
    await setKeepDone(api, done.id, 0);
    for (let i = 0; i < 25; i++) await addTask(api, 1, `t${i}`, done.id);
    expect((await board()).archived).toBe(0);
  });
});

// Like chat's messages (mesh-test s15): the board's reads must not grow with its tasks.
describe("listing a board", () => {
  it("reads each table a fixed number of times, however many tasks there are", async () => {
    const { MockPluginData } = await import("../../../../src/system/data");
    const reads = async (count: number) => {
      const { api, board } = setup();
      for (let i = 0; i < count; i++) {
        const { id } = await addTask(api, 1, `t${i}`, null);
        if (i % 4 === 0) await reactToTask(api, 1, id, "smile");
      }
      const spy = vi.spyOn(MockPluginData.prototype, "select");
      const listed = await board();
      const n = spy.mock.calls.length;
      spy.mockRestore();
      expect(listed.tasks).toHaveLength(count);
      return n;
    };
    expect(await reads(100)).toBe(await reads(10));
  });
});

describe("issues", () => {
  it("are listed apart from the board, start in triage and change status and severity", async () => {
    const { api, board } = setup();
    const task = await addTask(api, 1, "a task", null);
    const bug = await addIssue(api, 1, issue("a bug"));
    await setStatus(api, bug.id, "needs_testing");
    await setSeverity(api, bug.id, "severe");
    const listed = await board();
    expect(listed.tasks.map((t) => t.id)).toEqual([task.id]);
    expect(listed.issues).toHaveLength(1);
    expect(listed.issues[0]).toMatchObject({ id: bug.id, kind: "issue", status: "needs_testing", severity: "severe", columnId: 0 });
    await expect(setStatus(api, task.id, "resolved")).rejects.toThrow();
    await expect(setSeverity(api, bug.id, "huge" as "low")).rejects.toThrow();
    await expect(moveTask(api, bug.id, listed.columns[0].id, null)).rejects.toThrow();
  });

  it("can be deleted and restored", async () => {
    const { api, board } = setup();
    const bug = await addIssue(api, 1, issue("a bug"));
    await removeTask(api, bug.id);
    expect((await board()).issues).toHaveLength(0);
    await restoreTask(api, bug.id);
    expect((await board()).issues).toHaveLength(1);
  });
});

describe("dependencies", () => {
  it("show on both tasks, and refuse loops and other boards", async () => {
    const { api, board } = setup();
    const a = (await addTask(api, 1, "a", null)).id;
    const b = (await addIssue(api, 1, issue("b"))).id;
    const c = (await addTask(api, 1, "c", null)).id;
    const other = (await addTask(api, 2, "x", null)).id;
    await setDependency(api, a, b, true);
    await setDependency(api, b, c, true);
    const listed = await board();
    expect(listed.tasks.find((t) => t.id === a)!.dependsOn).toEqual([b]);
    expect(listed.issues[0].blocks).toEqual([a]);
    expect(listed.issues[0].dependsOn).toEqual([c]);
    await expect(setDependency(api, c, a, true)).rejects.toThrow("wait for each other");
    await expect(setDependency(api, a, a, true)).rejects.toThrow("itself");
    await expect(setDependency(api, a, other, true)).rejects.toThrow("another board");
    await setDependency(api, a, b, false);
    expect((await board()).tasks.find((t) => t.id === a)!.dependsOn).toEqual([]);
  });
});

describe("task history", () => {
  it("records who changed what, oldest first", async () => {
    const { api, board } = setup();
    const cols = (await board()).columns;
    const { id } = await addTask(api, 1, "t", null);
    const other = (await addTask(api, 1, "o", null)).id;
    await moveTask(api, id, cols[1].id, null);
    await moveTask(api, id, cols[1].id, null);
    await editTask(api, { id, title: "t2", notes: "n" });
    await assignTask(api, id, 7, true);
    await setDependency(api, id, other, true);
    const rows = await listHistory(api, id);
    expect(rows.map((r) => r.field)).toEqual(["column", "title", "notes", "assignee", "depends_on"]);
    expect(rows[1]).toMatchObject({ from: "t", to: "t2" });
    expect((await listHistory(api, other)).map((r) => r.field)).toEqual(["blocks"]);
  });
});

describe("converting", () => {
  it("turns a task into an issue and back, and logs it", async () => {
    const { api, board } = setup();
    const { id } = await addTask(api, 1, "t", null);
    await convertTask(api, id, "issue");
    let listed = await board();
    expect(listed.tasks).toHaveLength(0);
    expect(listed.issues[0]).toMatchObject({ id, status: "triage", severity: "none", columnId: 0 });
    await convertTask(api, id, "task");
    listed = await board();
    expect(listed.issues).toHaveLength(0);
    expect(listed.tasks[0].columnId).toBe(listed.columns[0].id);
    expect((await listHistory(api, id)).map((r) => r.field)).toEqual(["kind", "kind"]);
  });
});

describe("boards", () => {
  it("keeps columns, moves, tags, comments and reactions", async () => {
    const { api, board } = setup();
    const { columns } = await board();
    expect(columns.map((c) => c.name)).toEqual(["To do", "Doing", "Done"]);
    const [todo, , done] = columns.map((c) => c.id);
    const add = async (title: string) => (await addTask(api, 1, title, null)).id;
    const [a, b, c] = [await add("a"), await add("b"), await add("c")];
    await moveTask(api, c, todo, a);
    expect((await board()).tasks.map((t) => t.title)).toEqual(["c", "a", "b"]);
    await moveTask(api, a, done, null);
    expect((await board()).tasks.find((t) => t.id === a)?.doneAt).not.toBeNull();
    const { id: bug } = await addTag(api, 1, "#Bug");
    await expect(addTag(api, 1, "bug")).rejects.toThrow(/already exists/);
    expect(await tagTask(api, b, bug)).toEqual({ added: true });
    await addComment(api, b, "looks fine");
    await reactToTask(api, 1, b, "smile");
    expect((await board()).tasks.find((t) => t.id === b)).toMatchObject({ tagIds: [bug], commentCount: 1, reactions: [{ code: "smile", count: 1 }] });
    const { id: extra } = await addComment(api, b, "typo");
    await editComment(api, extra, "fixed");
    const comments = async () => (await api.read(tables.comments, { task_id: b })).filter((r) => r.deleted !== true);
    expect((await comments()).find((r) => r.id === extra)).toMatchObject({ body: "fixed", edited_at: expect.any(String) });
    await removeComment(api, extra);
    expect((await comments()).map((r) => r.body)).toEqual(["looks fine"]);
    await removeTask(api, c);
    expect((await board()).tasks.map((t) => t.title)).toEqual(["b", "a"]);
    await restoreTask(api, c);
    expect((await board()).tasks.map((t) => t.title)).toEqual(["c", "b", "a"]);
    await removeTag(api, bug);
    expect((await board()).tasks.find((t) => t.id === b)?.tagIds).toEqual([]);
    await restoreTag(api, bug);
    expect((await board()).tasks.find((t) => t.id === b)?.tagIds).toEqual([bug]);
    await removeColumn(api, todo);
    const after = await board();
    expect(after.columns).toHaveLength(2);
    expect(after.tasks.filter((t) => t.title !== "a").every((t) => t.columnId === after.columns[0].id)).toBe(true);
  });

  it("keeps several assignees, and the old single assignee column", async () => {
    const backend = new MockBackend();
    backend.load(tasks);
    const api = new ApiClient(new MockTransport(backend, 0)).plugin("tasks");
    const [a, old] = [(await addTask(api, 1, "a", null)).id, (await addTask(api, 1, "old", null)).id];
    const assignees = async (id: number) => (await getTask(api, id)).assigneeIds;
    expect(await assignTask(api, a, 7, true)).toEqual({ changed: true });
    expect(await assignTask(api, a, 7, true)).toEqual({ changed: false });
    await assignTask(api, a, 8, true);
    expect(await assignees(a)).toEqual([7, 8]);
    await editTask(api, { id: a, title: "renamed", notes: "" });
    expect(await assignees(a)).toEqual([7, 8]);
    await assignTask(api, a, 7, false);
    expect(await assignees(a)).toEqual([8]);

    // A task from before several assignees names one in assignee_id; it moves into a row on the next change.
    backend.data("tasks").update("tasks_tasks", { assignee_id: 5 }, { id: old });
    expect(await assignees(old)).toEqual([5]);
    await assignTask(api, old, 6, true);
    expect(await assignees(old)).toEqual([5, 6]);
    expect(backend.data("tasks").select("tasks_tasks", { id: old })[0].assignee_id).toBeNull();
    await assignTask(api, old, 5, false);
    expect(await assignees(old)).toEqual([6]);
  });
});

describe("a board's connected channel", () => {
  it("is the newest connection, or none", () => {
    expect(connectedId([])).toBeNull();
    expect(connectedId([{ id: 4, connected_id: 9 }, { id: 2, connected_id: 7 }])).toBe(9);
  });

  it("can't be set where the workspace's plugin has no table for it yet", async () => {
    const { api } = setup();
    await expect(connectChannel(api, 1, 9)).rejects.toThrow(/older Tasks plugin/);
  });

  it("replaces the one before, and goes when disconnected", async () => {
    const backend = new MockBackend();
    backend.load(declaredPlugin({ name: "tasks", version: "1.1.0", description: "", tables: [
      { name: "tasks_connections", parent: null, columns: { channel_id: "bigint", connected_id: "bigint" } },
    ] }));
    const api = new ApiClient(new MockTransport(backend)).plugin("tasks");
    const now = async () => connectedId(await api.read(tables.connections, { channel_id: 1 }));
    await connectChannel(api, 1, 9);
    await connectChannel(api, 1, 8);
    expect(await now()).toBe(8);
    expect(await api.read(tables.connections)).toHaveLength(1);
    await connectChannel(api, 1, null);
    expect(await now()).toBeNull();
  });
});

describe("the images of a deleted task", () => {
  const image = (n: number) => `![image](mwc:${String(n).repeat(64)})`;
  // A workspace that has the plugin's current package.
  function current() {
    const declared = resolveDeclared({ manifest: tasksManifest as unknown as PluginManifest } as ClientPlugin);
    const backend = new MockBackend();
    backend.load(declaredPlugin({ ...declared, description: "", tables: packagedTables(declared)! }));
    return new ApiClient(new MockTransport(backend)).plugin("tasks");
  }
  const row = async (api: ReturnType<typeof current>, id: number) => (await api.read(tables.tasks, { id }))[0];

  it("are counted once each, in its text and comments", async () => {
    const api = current();
    const { id } = await addIssue(api, 1, { ...issue("a bug"), steps: `${image(1)} ${image(2)}` });
    expect(await countImages(api, id)).toBe(2);
    await addComment(api, id, `again ${image(1)}, and ${image(3)}`);
    const gone = (await addComment(api, id, image(4))).id;
    expect(await countImages(api, id)).toBe(4);
    await removeComment(api, gone);
    expect(await countImages(api, id)).toBe(3);
    expect(await countImages(api, (await addTask(api, 1, "plain", null)).id)).toBe(0);
  });

  it("are kept 30 days, or go at once when asked, and a restored task keeps them again", async () => {
    const api = current();
    const { id } = await addIssue(api, 1, { ...issue("a bug"), steps: image(1) });
    const day = 24 * 60 * 60 * 1000;
    await removeTask(api, id);
    const until = Date.parse(String((await row(api, id)).content_until));
    expect(Math.abs(until - Date.now() - 30 * day)).toBeLessThan(60_000);
    await restoreTask(api, id);
    expect(await row(api, id)).toMatchObject({ deleted: false, content_until: null });
    await removeTask(api, id, true);
    // Over for devices whose clock is behind too.
    expect(Date.parse(String((await row(api, id)).content_until))).toBeLessThan(Date.now() - 365 * day);
  });

  it("can't be deleted with it where the workspace has an older plugin, which still deletes and restores", async () => {
    const { api, board } = setup();
    const { id } = await addIssue(api, 1, { ...issue("a bug"), steps: image(1) });
    expect(await countImages(api, id)).toBe(0);
    await removeTask(api, id, true);
    expect((await board()).issues).toHaveLength(0);
    await restoreTask(api, id);
    expect((await board()).issues).toHaveLength(1);
  });
});
