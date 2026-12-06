import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Channel } from "../../../src/core/workspaces";
import type { UploadTree } from "../../../src/plugins/builtin/files/folders";

const dropped: { tree: UploadTree } = { tree: { name: "", files: [], folders: [] } };
const uploadTree = vi.fn(async () => [1]);
const showToast = vi.fn();
const list = vi.fn(async () => ({ rows: [{ name: "taken.bin" }] }));

vi.mock("../../../src/core/workspaces", () => ({
  workspaceApi: () => ({ plugin: () => ({ call: list }) }),
  channelLabel: (_workspaceId: string, channel: Channel) => `#${channel.name}`,
}));
vi.mock("../../../src/core/notices", () => ({ showToast }));
vi.mock("../../../src/theme/sounds", () => ({ playSound: () => {} }));
vi.mock("../../../src/plugins/builtin/docs/transfer", () => ({}));
vi.mock("../../../src/plugins/builtin/code/data", () => ({}));
vi.mock("../../../src/plugins/builtin/code/transfer", () => ({}));
vi.mock("../../../src/plugins/builtin/files/folders", async (original) => ({
  ...(await original<typeof import("../../../src/plugins/builtin/files/folders")>()),
  fromDrop: async () => dropped.tree,
}));
vi.mock("../../../src/plugins/builtin/files/data", async (original) => ({
  ...(await original<typeof import("../../../src/plugins/builtin/files/data")>()),
  uploadTree,
}));

const { dropFilesOnChannel } = await import("../../../src/plugins/builtin/channelFileDrop");
const { folderUploadPlace } = await import("../../../src/plugins/builtin/files/data");

const files = { id: 7, type: "files", name: "files" } as Channel;

describe("files dropped on a channel in the channel bar", () => {
  beforeEach(() => {
    uploadTree.mockClear();
    showToast.mockClear();
  });

  it("uploads where the Files view lists its root's uploads, and says so", async () => {
    dropped.tree = { name: "", files: [new File(["x"], "big.bin")], folders: [] };
    expect(await dropFilesOnChannel("ws", files, {} as DataTransfer)).toBeNull();
    expect(showToast).toHaveBeenCalledWith('Uploading "big.bin" to #files.');
    const [, place, channelId, folderId, tree, taken] = uploadTree.mock.calls[0] as unknown as [unknown, string, number, null, UploadTree, Set<string>];
    expect(place).toBe(folderUploadPlace("ws", 7, null));
    expect([channelId, folderId, tree]).toEqual([7, null, dropped.tree]);
    expect([...taken]).toEqual(["taken.bin"]);
  });

  it("counts several items", async () => {
    dropped.tree = { name: "", files: [new File(["x"], "a.bin")], folders: [{ name: "photos", files: [], folders: [] }] };
    await dropFilesOnChannel("ws", files, {} as DataTransfer);
    expect(showToast).toHaveBeenCalledWith("Uploading 2 items to #files.");
  });

  it("does nothing when nothing was dropped", async () => {
    dropped.tree = { name: "", files: [], folders: [] };
    expect(await dropFilesOnChannel("ws", files, {} as DataTransfer)).toBeNull();
    expect(showToast).not.toHaveBeenCalled();
    expect(uploadTree).not.toHaveBeenCalled();
  });
});
