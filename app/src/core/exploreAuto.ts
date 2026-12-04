// Creates the Explore MakeWork workspace for an account's very first start: once per account, whatever device it is on
// and whatever happened to its workspaces since.
import { account } from "./account";
import { devBuild } from "./devBuild";
import { readJson, writeJson } from "./storage";
import { importExplorePreset } from "./explorePreset";
import { claimExplore } from "./serverless";

const key = (id: string) => `mw.explore.offered.${id}`;

export async function ensureExplorePreset(): Promise<void> {
  const me = account();
  if (devBuild || !me || readJson<boolean>(key(me.id), false)) return;
  if (!(await claimExplore())) return;
  writeJson(key(me.id), true);
  await importExplorePreset();
}
