// What an open channel shows once its plugins changed.
import { describe, expect, it } from "vitest";
import { channelViewFor, registerBuiltIn, setEnabled, viewToShow, type FoundView } from "../../src/plugins/registry";
import type { ChannelView, PluginManifest } from "../../src/plugins/types";

const found = (id: string, version: string, updatesBuiltIn = false): FoundView =>
  ({ view: () => {}, plugin: { id, name: id, version } as PluginManifest, updatesBuiltIn });

describe("a channel that is open while its plugin changes", () => {
  it("shows what was found when it opens", () => {
    const docs = found("docs", "2", true);
    expect(viewToShow(undefined, docs)).toBe(docs);
  });

  it("goes on with a new version, and with an older one", () => {
    const four = found("example.search", "4");
    const five = found("example.search", "5");
    expect(viewToShow(four, five)).toBe(five);
    expect(viewToShow(five, four)).toBe(four);
  });

  it("stays as it is when another plugin changed", () => {
    const open = found("example.search", "5");
    expect(viewToShow(open, { ...open })).toBe(open);
  });

  it("stays when a built-in took a newer copy by itself", () => {
    const open = found("docs", "1");
    expect(viewToShow(open, found("docs", "2", true))).toBe(open);
  });

  it("doesn't stay with a plugin that no longer shows the channel", () => {
    const copy = found("docs", "2", true);
    expect(viewToShow(found("example.docs", "1"), copy)).toBe(copy);
  });
});

describe("the view of a channel type", () => {
  const plugin = (id: string, version: string, view: ChannelView) =>
    ({ manifest: { id, name: id, version }, channelViews: { opened: view } });

  it("is the newest enabled plugin's, and an updated plugin's new one", () => {
    const [first, second, updated]: ChannelView[] = [() => {}, () => {}, () => {}];
    registerBuiltIn(plugin("example.first", "1", first));
    registerBuiltIn(plugin("example.second", "1", second));
    expect(channelViewFor("opened")).toMatchObject({ view: second, plugin: { id: "example.second" }, updatesBuiltIn: false });
    registerBuiltIn(plugin("example.second", "2", updated));
    expect(channelViewFor("opened")?.view).toBe(updated);
    setEnabled("example.second", false);
    expect(channelViewFor("opened")?.view).toBe(first);
    setEnabled("example.second", true);
    expect(channelViewFor("unknown")).toBeUndefined();
  });
});
