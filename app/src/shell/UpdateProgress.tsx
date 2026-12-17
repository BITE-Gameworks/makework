import { Show } from "solid-js";
import { formatBytes } from "../core/time";
import { updateAvailable, updateProgress } from "../core/updates";
import { ProgressBar } from "../ui/UploadList";

// How far an update is: what has been downloaded, then that it is being installed and restarted.
export default function UpdateProgress() {
  const label = () => {
    const { done, total, stage } = updateProgress() ?? { done: 0, total: 0 };
    if (stage === "installing") return "Installing...";
    if (stage === "restarting") return "Restarting...";
    if (!total) return done ? `Downloaded ${formatBytes(done)}` : "Starting the download...";
    return done < total ? `Downloaded ${formatBytes(done)} of ${formatBytes(total)} (${Math.floor((done / total) * 100)}%)` : "Installing...";
  };
  return (
    <Show when={updateProgress()}>
      {(progress) => (
        <div class="update-progress mw-fade-in">
          <ProgressBar value={progress().stage && progress().stage !== "downloading" ? 1 : progress().total ? progress().done / progress().total : 0} label={`Downloading version ${updateAvailable()}`} />
          <p class="hint">{label()}</p>
        </div>
      )}
    </Show>
  );
}
