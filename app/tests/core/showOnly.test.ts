// A code editor's window shows two channels: other ones open in the main window.
import { beforeEach, expect, it, vi } from "vitest";
const openInMain = vi.fn();
vi.mock("../../src/core/popout", async (original) => ({ ...(await original<object>()), isPopout: () => true, openInMain: (place: object) => openInMain(place) }));
import { current, openChannel, seedPopoutTab, showOnly } from "../../src/core/navigation";

beforeEach(() => {
  openInMain.mockClear();
  seedPopoutTab({ workspaceId: "w", channelId: 1 });
});

it("opens a link to a channel it doesn't show in the main window", () => {
  showOnly((id) => id === 1 || id === 2);
  openChannel("w", 3, { kind: "page", id: 9 });
  openChannel("other", 1);
  expect(openInMain.mock.calls).toEqual([[{ workspaceId: "w", channelId: 3, target: { kind: "page", id: 9 } }], [{ workspaceId: "other", channelId: 1 }]]);
  openChannel("w", 2);
  expect(openInMain).toHaveBeenCalledTimes(2);
  expect(current()).toMatchObject({ workspaceId: "w", channelId: 2 });
});
