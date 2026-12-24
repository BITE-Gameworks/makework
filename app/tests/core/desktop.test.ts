import { describe, expect, it, vi } from "vitest";
import { ApiRequestError, ShownError, userMessage } from "../../src/api/client";
import { desktopError } from "../../src/core/desktop";

describe("desktop call errors", () => {
  it("shows the main process's message without Electron's prefix", () => {
    const e = new Error("Error invoking remote method 'git:pick-folder': Error: Git isn't installed. Install it from git-scm.com and try again.");
    expect(userMessage(desktopError(e))).toBe("Git isn't installed. Install it from git-scm.com and try again.");
  });

  it("asks for a restart when the running app doesn't know the call yet", () => {
    const e = new Error("Error invoking remote method 'secret:set': Error: No handler registered for 'secret:set'");
    expect(userMessage(desktopError(e))).toBe("Restart the app to finish updating it.");
  });

  it("are read by a plugin's package, which has its own copy of the error classes", async () => {
    vi.resetModules();
    const copy = await import("../../src/api/client");
    expect(copy.ShownError).not.toBe(ShownError);
    expect(copy.userMessage(new ShownError("Turn on Web search."))).toBe("Turn on Web search.");
    expect(copy.detailedMessage(new ApiRequestError("access_denied", "Only admins can do that.", null))).toBe("Only admins can do that.");
  });
});
