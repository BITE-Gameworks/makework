import { describe, expect, it } from "vitest";
import { askerOf, beginJob, currentJob, isWorking, JobEnded, stopJob } from "../../src/agents/jobs";

const atMost = (tokens: number) => async () => tokens;

describe("jobs", () => {
  it("stops a job and its helper's job", async () => {
    const leader = beginJob(1, 7, atMost(0));
    const helper = beginJob(2, 7, atMost(0), leader);
    expect(isWorking(2)).toBe(true);
    expect(askerOf(1)).toBe(7);
    expect(stopJob(1)).toBe(true);
    await expect(helper.check()).rejects.toThrow(JobEnded);
    helper.end();
    leader.end();
    expect(isWorking(1)).toBe(false);
    expect(currentJob(1)).toBeUndefined();
    expect(stopJob(1)).toBe(false);
  });

  it("ends a job over its limit, and a leader's helpers once they are over it together", async () => {
    const leader = beginJob(1, 7, atMost(100));
    const first = beginJob(2, 7, atMost(0), leader);
    const second = beginJob(3, 7, atMost(50), leader);
    first.add(60);
    second.add(40);
    await Promise.all([leader, first, second].map((job) => job.check()));
    second.add(20);
    await expect(second.check()).rejects.toThrow(/used 60 tokens, over the limit of 50\./);
    for (const job of [leader, first]) await expect(job.check()).rejects.toThrow(/used 120 tokens, over the limit of 100\. .*`\/limit`/);
    for (const job of [first, second, leader]) job.end();
  });

  it("takes a limit that changes while it runs", async () => {
    let limit = 50_000;
    const job = beginJob(3, 7, async () => limit);
    job.add(50_001);
    await expect(job.check()).rejects.toThrow("used 50,001 tokens, over the limit of 50,000");
    limit = 200_000;
    await job.check();
    limit = 10;
    await expect(job.check()).rejects.toThrow(JobEnded);
    job.end();
  });

  it("keeps a bot's earlier job running beside a newer one, and stops them all", async () => {
    const first = beginJob(4, 7, atMost(0));
    const second = beginJob(4, 8, atMost(0));
    expect(first.signal.aborted).toBe(false);
    expect(askerOf(4)).toBe(8);
    // A member stops only what they asked for.
    expect(stopJob(4, 9)).toBe(false);
    expect(stopJob(4, 7)).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(stopJob(4)).toBe(true);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(true);
    second.end();
    expect(isWorking(4)).toBe(true);
    expect(askerOf(4)).toBe(7);
    first.end();
    expect(isWorking(4)).toBe(false);

    const leader = beginJob(5, 7, atMost(0));
    stopJob(5);
    const late = beginJob(6, 7, atMost(0), leader);
    await expect(late.check()).rejects.toThrow(JobEnded);
    late.end();
    leader.end();
  });

  it("has no limit with a limit of 0", async () => {
    const job = beginJob(3, 7, atMost(0));
    job.add(1e9);
    await job.check();
    job.end();
  });
});
