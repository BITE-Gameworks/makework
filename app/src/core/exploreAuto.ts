// Automatically creates the Explore MakeWork preset for new or offline users on their first start.
// Only when the account has no workspace on any device, and marked per account so deleting it doesn't bring it back.
// A device that can't tell yet (the account's list unread) asks again on its next start.
import { account } from "./account";
import { readJson, writeJson } from "./storage";
import { importExplorePreset } from "./explorePreset";
import { hasAnyWorkspace } from "./serverless";

const key = (id: string) => `mw.explore.offered.${id}`;

const listWaitMs = 5000;

export async function ensureExplorePreset(): Promise<void> {
  const me = account();
  if (!me || readJson<boolean>(key(me.id), false)) return;
  if ((await hasAnyWorkspace(listWaitMs)) !== false) return;
  writeJson(key(me.id), true);
  try {
    await importExplorePreset();
  } catch (e) {
    console.warn("Explore preset not created:", e);
  }
}
