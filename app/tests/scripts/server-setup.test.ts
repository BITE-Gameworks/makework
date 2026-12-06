import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS script without types
import { publicConfig } from "../../scripts/pack-servers.mjs";
// @ts-expect-error plain JS script without types
import { customDomainsOf, databaseIdOf, varOf, withCustomDomain, withDatabaseId, withVar } from "../../scripts/server-setup.mjs";

const downloaded = (folder: string) =>
  publicConfig(readFileSync(new URL(`../../../${folder}/wrangler.toml`, import.meta.url), "utf8")) as string;

describe("setting up a server", () => {
  it("sees a downloaded config as not set up yet", () => {
    expect(databaseIdOf(downloaded("user-server"))).toBeNull();
    expect(databaseIdOf(downloaded("turn-worker"))).toBeNull();
  });

  it("puts the database id in place of the placeholder", () => {
    const toml = withDatabaseId(downloaded("turn-worker"), "11111111-2222-3333-4444-555555555555");
    expect(databaseIdOf(toml)).toBe("11111111-2222-3333-4444-555555555555");
    expect(toml).toContain('binding = "DB"');
  });

  it("replaces a var, uncomments one, and adds a missing one to [vars]", () => {
    let toml = downloaded("user-server");
    toml = withVar(toml, "MAIL_FROM", "accounts@example.com");
    toml = withVar(toml, "FEEDBACK_TO", "me@example.com");
    toml = withVar(toml, "NEW_ONE", "x");
    expect(varOf(toml, "MAIL_FROM")).toBe("accounts@example.com");
    expect(varOf(toml, "FEEDBACK_TO")).toBe("me@example.com");
    expect(toml).not.toMatch(/^# FEEDBACK_TO/m);
    expect(toml.indexOf("NEW_ONE")).toBeGreaterThan(toml.indexOf("[vars]"));
  });

  it("reads a commented-out var as missing", () => {
    expect(varOf(downloaded("user-server"), "FEEDBACK_TO")).toBeNull();
  });

  it("keeps quotes inside a value from ending the string", () => {
    const toml = withVar("[vars]\n", "NAME", 'My "server"');
    expect(toml).toContain('NAME = "My \\"server\\""');
  });

  it("adds a custom domain once, after everything else", () => {
    const once = withCustomDomain(downloaded("turn-worker"), "turn.example.com");
    const twice = withCustomDomain(once, "turn.example.com");
    expect(twice).toBe(once);
    expect(customDomainsOf(once)).toEqual(["turn.example.com"]);
    expect(once.trimEnd().endsWith("custom_domain = true")).toBe(true);
    // A var set after the domain still lands in [vars], not in the route's table.
    const withCap = withVar(once, "CAP_GB", "100");
    expect(withCap.indexOf('CAP_GB = "100"')).toBeLessThan(withCap.indexOf("[[routes]]"));
  });
});
