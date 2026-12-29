// What the tray shows while the window is away (electron/background.js): the call, whether the microphone or a share
// is on, how far uploads are, and an update; and the tray menu's Mute, Leave and update actions. Main window only.
import { createEffect, createRoot, onCleanup } from "solid-js";
import { call, leaveVoice, sharedPicture, sharedSound, toggleMute, transmitting, voiceBlocked } from "../voice/state";
import { desktop, type TrayStatus } from "./desktop";
import { canSelfUpdate, installUpdate, updateAvailable, updateProgress } from "./updates";
import { runningUploads } from "./uploads";

export function watchTrayStatus(): void {
  const tray = desktop?.tray;
  if (!tray) return;
  createRoot(() => {
    createEffect(() => {
      const uploads = runningUploads();
      const size = uploads.reduce((sum, u) => sum + u.size, 0);
      const done = uploads.reduce((sum, u) => sum + u.size * u.progress, 0);
      const updating = updateProgress();
      const status: TrayStatus = {
        inCall: call() !== null,
        muted: voiceBlocked(),
        microphoneOn: transmitting(),
        sharing: sharedPicture() !== null || sharedSound() !== null,
        uploads: uploads.length,
        uploadProgress: size ? done / size : 0,
        update: canSelfUpdate() ? updateAvailable() : null,
        updateProgress: updating ? (updating.total ? updating.done / updating.total : 0) : null,
      };
      tray.setStatus(status);
    });
    const stop = tray.onAction((action) => {
      if (action === "mute") toggleMute();
      else if (action === "leave") void leaveVoice();
      else if (action === "update") void installUpdate();
    });
    onCleanup(stop);
  });
}
