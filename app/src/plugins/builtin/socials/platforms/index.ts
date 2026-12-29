import type { Adapter } from "./api";
import { bluesky } from "./bluesky";
import { discord } from "./discord";
import { instagram } from "./instagram";
import type { PlatformId } from "./list";
import { mastodon } from "./mastodon";
import { tiktok } from "./tiktok";
import { x } from "./x";
import { youtube } from "./youtube";

export const adapters: Partial<Record<PlatformId, Adapter>> = { bluesky, mastodon, youtube, discord, instagram, x, tiktok };
