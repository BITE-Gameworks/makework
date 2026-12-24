import type { execFile } from "node:child_process";

export function noticesAnswer(run?: typeof execFile, platform?: string, env?: Record<string, string | undefined>): Promise<boolean>;
