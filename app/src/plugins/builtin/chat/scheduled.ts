import { workspaceApi, workspaces } from "../../../core/workspaces";
import { registerScheduler } from "../../../messaging/scheduled";
import { postMessage } from "./data";

// Chat messages wait on this device and are posted once due, while their workspace is connected; with the app
// closed at their time they go when it next runs.
registerScheduler("chat", {
  async due(m) {
    const workspaceId = String(m.target.workspaceId);
    if (workspaces.byId[workspaceId]?.status !== "ready") return false;
    const threadId = m.target.threadId === null ? null : Number(m.target.threadId);
    await postMessage(workspaceApi(workspaceId).plugin("chat"), Number(m.target.channelId), threadId, m.text, [], m.target.inChannel === true);
    return true;
  },
});
