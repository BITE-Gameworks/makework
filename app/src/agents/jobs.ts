// The job an agent is working on right now: lets it be stopped and keeps its token limit. A helper's job hangs under its
// leader's: stopping the leader stops the helpers, and their tokens count towards the leader's limit, which ends them too.
import { createStore } from "solid-js/store";

// The most tokens a job may use, 0 for no limit. Asked at every check, so a change counts while the job runs.
export type TokenLimit = () => Promise<number>;

export const tokenCount = (tokens: number): string => tokens.toLocaleString("en-US");

// Thrown when a job was stopped or ran over its limit; the message says which.
export class JobEnded extends Error {}

export interface Job {
  signal: AbortSignal;
  asker: number;
  // Used so far, its helpers' included.
  tokens(): number;
  add(tokens: number): void;
  // Throws JobEnded once the job was stopped, or is over its limit or its leader's.
  check(): Promise<void>;
  end(): void;
}

type Entry = { controller: AbortController; tokens: number; asker: number; job?: Job };
// A bot's jobs, oldest first: two people can ask the same bot at once, and both jobs run.
const jobs = new Map<number, Entry[]>();
const [working, setWorking] = createStore<Record<number, true>>({});

export const isWorking = (botUserId: number): boolean => working[botUserId] === true;
const newest = (botUserId: number): Entry | undefined => jobs.get(botUserId)?.at(-1);

// A helper whose leader was stopped already starts stopped.
export function beginJob(botUserId: number, asker: number, limit: TokenLimit, parent?: Job): Job {
  const controller = new AbortController();
  const entry: Entry = { controller, tokens: 0, asker };
  jobs.set(botUserId, [...(jobs.get(botUserId) ?? []), entry]);
  setWorking(botUserId, true);
  const stopWithParent = () => controller.abort();
  if (parent?.signal.aborted) controller.abort();
  else parent?.signal.addEventListener("abort", stopWithParent);
  const job: Job = {
    signal: controller.signal,
    asker,
    tokens: () => entry.tokens,
    add(tokens) {
      entry.tokens += tokens;
      parent?.add(tokens);
    },
    async check() {
      const most = await limit();
      if (controller.signal.aborted) throw new JobEnded("Stopped.");
      if (most > 0 && entry.tokens > most)
        throw new JobEnded(`This job used ${tokenCount(entry.tokens)} tokens, over the limit of ${tokenCount(most)}. A member who manages bots can raise it with \`/limit\`.`);
      await parent?.check();
    },
    end() {
      parent?.signal.removeEventListener("abort", stopWithParent);
      const left = (jobs.get(botUserId) ?? []).filter((e) => e !== entry);
      if (left.length) jobs.set(botUserId, left);
      else {
        jobs.delete(botUserId);
        setWorking(botUserId, undefined as never);
      }
    },
  };
  entry.job = job;
  return job;
}

// The job a bot started last, if it works on any.
export const currentJob = (botUserId: number): Job | undefined => newest(botUserId)?.job;

// Who asked for the job a bot started last, if it works on one.
export const askerOf = (botUserId: number): number | undefined => newest(botUserId)?.asker;

// Stops a bot's jobs, or with `asker` only the ones that member asked for. True when there was a job to stop.
export function stopJob(botUserId: number, asker?: number): boolean {
  const entries = (jobs.get(botUserId) ?? []).filter((entry) => asker === undefined || entry.asker === asker);
  for (const entry of entries) entry.controller.abort();
  return entries.length > 0;
}
