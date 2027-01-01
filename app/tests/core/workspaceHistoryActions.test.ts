import { expect, it } from "vitest";
import { planWorkspaceRevert, planWorkspaceUndo } from "../../src/core/workspaceHistoryActions";
import type { Ledger } from "../../src/p2p/ledger";
import type { Op } from "../../src/p2p/log";
import { longestStall } from "../heartbeat";

it("checks a pasted block of cells against later changes without blocking input", async () => {
  const cell = (id: number): Op => ({
    ext: "sheets", table: "sheets_cells", kind: "insert", id,
    values: { sheet_id: 1, row: id, col: 1, value: String(id) },
  });
  const pasted = Array.from({ length: 400 }, (_, i) => cell(i + 1));
  const log = Array.from({ length: 50_000 }, (_, i) => ({
    commit: { hash: String(i), author: "AAAA", action: "sheets.write", ops: i === 1 ? pasted : [cell(i + 400)] },
    rejected: null,
  }));
  log[2].commit.ops = [{ ...cell(1), kind: "update", values: { value: "edited" } }];
  const state = (ops: Op[]) => ({ tables: [["sheets/sheets_cells", ops.map((op) => [op.id, { values: op.values }])]] });
  const current = state([...pasted.slice(1), ...log.slice(2).flatMap(({ commit }) => commit.ops)]);
  const ledger = {
    flush: async () => {}, fullLog: async () => log, snapshotState: async () => current,
    stateAt: async (index: number) => state(index === 1 ? [] : pasted),
  } as unknown as Ledger;
  const stall = await longestStall(async () => {
    const plan = await planWorkspaceUndo(ledger, "1");
    expect(plan.operations).toHaveLength(400);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]).toContain("sheets/sheets_cells/1:");
  });
  expect(stall).toBeLessThan(200);
}, 10_000);

it("plans a large channel revert without blocking input", async () => {
  const log = Array.from({ length: 50_000 }, (_, i) => ({ commit: { hash: String(i) }, rejected: null }));
  const state = (count: number) => ({
    tables: [["chat/chat_messages", Array.from({ length: count }, (_, i) => [i, { values: {
      channel_id: 1, body: "message " + i, author_id: 1, created_at: "2026-01-01", edited_at: null, thread_id: null,
      deleted: false, kind: "text", buttons: null, action: false, steps: null, in_channel: false,
    } }])]],
  });
  const target = state(45_000);
  const current = state(50_000);
  const ledger = {
    log: () => log, snapshotState: async () => current, stateAt: async () => target,
  } as unknown as Ledger;
  const stall = await longestStall(async () => {
    const plan = await planWorkspaceRevert(ledger, 44_999, 1);
    expect(plan.operations).toHaveLength(5000);
  });
  expect(stall).toBeLessThan(200);
});
