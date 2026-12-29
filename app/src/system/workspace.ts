// The workspace's own settings that belong to no plugin, as keys and values. Each key's prefix names the permission
// that may change it (settingPermission), so a new core setting is a new key, not a new table.
import type { MockPlugin } from "./backend";
import { InvalidRequest } from "./errors";
import { appVersion } from "../core/version";
import type { Permission } from "../p2p/permissions";

// Tokens (read and written) each member may use of the nodes' AI per day (UTC); none or 0 is no limit.
export const dailyTokensKey = "ai.dailyTokens";

// The members (user ids) whose shared AI Nodes the others use (p2p/memberAi.ts).
export const aiSharersKey = "ai.sharers";

// How many of the newest changes compacting leaves as they are, and how many more there are before it is due.
export const historyKeepKey = "history.keep";
export const leastHistoryKept = 10_000;
export const historyKept = (value: unknown): number => Math.max(leastHistoryKept, Math.round(Number(value) || 0));

const keyPattern = /^[a-z][a-z0-9]*(\.[a-zA-Z0-9_-]+)+$/;
export const settingValueLimit = 16 * 1024;

const prefixPermissions: Record<string, Permission> = { ai: "manage_ai", history: "manage_history" };

// The permission that changes a key, or null for keys no app knows yet (refused).
export function settingPermission(key: unknown): Permission | null {
  const prefix = String(key ?? "").split(".")[0];
  return prefixPermissions[prefix] ?? null;
}

export const workspace: MockPlugin = {
  manifest: {
    name: "workspace",
    version: appVersion,
    description: "The workspace's own settings, such as its AI.",
    tables: [{ name: "workspace_settings", parent: null, columns: { key: "text", value: "text" } }],
  },

  register({ data, onApi, onApiRead }) {
    onApiRead((r) => data.select(r.table, r.where));

    onApi("set", "Sets one workspace setting; an empty value removes it.", [
      { name: "key", type: "text" }, { name: "value", type: "text" },
    ], (r) => {
      const key = String(r.args.key ?? "");
      const value = String(r.args.value ?? "");
      if (!keyPattern.test(key) || key.length > 80 || !settingPermission(key)) throw new InvalidRequest(`Unknown setting '${key}'.`);
      if (value.length > settingValueLimit) throw new InvalidRequest("That setting is too long.");
      const old = data.select("workspace_settings", { key })[0];
      if (!value) return { removed: old ? data.delete("workspace_settings", { id: old.id }) : 0 };
      if (old) data.update("workspace_settings", { value }, { id: old.id });
      else data.insert("workspace_settings", { key, value });
      return { set: true };
    });
  },
};
