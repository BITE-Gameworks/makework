import { describe, expect, it } from "vitest";
import { globMatcher } from "../../../../src/plugins/builtin/code/glob";

describe("watched file patterns", () => {
  it("matches as language servers mean them", () => {
    const rust = globMatcher("**/*.rs");
    expect(rust("/home/me/app/src/main.rs")).toBe(true);
    expect(rust("/home/me/app/src/main.rsx")).toBe(false);
    const manifests = globMatcher("**/{Cargo.toml,Cargo.lock}");
    expect(manifests("/p/Cargo.toml")).toBe(true);
    expect(manifests("/p/crates/a/Cargo.lock")).toBe(true);
    expect(manifests("/p/Cargo.json")).toBe(false);
    const sources = globMatcher("/p/src/**/*.{c,h}");
    expect(sources("/p/src/a/b.h")).toBe(true);
    expect(sources("/p/src/b.c")).toBe(true);
    expect(sources("/p/include/b.h")).toBe(false);
    expect(globMatcher("*.py")("main.py")).toBe(true);
    expect(globMatcher("*.py")("app/main.py")).toBe(false);
    expect(globMatcher("file?.[ch]")("file1.c")).toBe(true);
    expect(globMatcher("file?.[!ch]")("file1.c")).toBe(false);
    expect(globMatcher("a+b(c).txt")("a+b(c).txt")).toBe(true);
  });
});
