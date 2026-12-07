import { beforeAll, describe, expect, it } from "vitest";
import { channelType, channelTypes } from "../../src/core/channelTypes";
import { registerBuiltIn, setEnabled } from "../../src/plugins/registry";
import type { ClientPlugin } from "../../src/plugins/types";

const plugin = (id: string, type: string, label: string): ClientPlugin => ({
  manifest: { id, name: label, version: "1.0.0", contributes: { channelTypes: [{ id: type, label, icon: "file", ownWindow: false }] } },
});

beforeAll(() => {
  registerBuiltIn(plugin("test.calls", "calls", "Calls"));
  registerBuiltIn(plugin("test.notes", "notes", "Notes"));
});

describe("channel types", () => {
  it("come from the plugin that contributes them", () => {
    expect(channelType("calls")).toMatchObject({ label: "Calls", ownWindow: false });
    expect(channelType("unknown")).toMatchObject({ label: "unknown", icon: "channel-other" });
  });

  it("keep a disabled plugin's name, but aren't offered for new channels", () => {
    setEnabled("test.notes", false);
    expect(channelType("notes").label).toBe("Notes");
    expect(channelTypes().map((t) => t.id)).not.toContain("notes");
    setEnabled("test.notes", true);
  });
});
