// Files dropped on a files or code channel in the channel bar go to the root of that channel.
import { showToast } from "../../core/notices";
import { channelLabel, workspaceApi, type Channel } from "../../core/workspaces";
import { playSound } from "../../theme/sounds";
import { entriesOf, expandZips } from "./docs/transfer";
import { listChildren } from "./code/data";
import { importFiles } from "./code/transfer";
import { folderUploadPlace, uploadTree } from "./files/data";
import { fromDrop, itemCount } from "../../ui/uploadTree";

export const acceptsFiles = (channel: Channel) => channel.type === "files" || channel.type === "code";

// The channel's view may not be open: a toast says the drop was taken, and the Files view at the channel's root shows
// the uploads' progress. Resolves to a message about files left out, or null.
export async function dropFilesOnChannel(workspaceId: string, channel: Channel, data: DataTransfer): Promise<string | null> {
  const tree = await fromDrop(data);
  const count = itemCount(tree);
  if (!count) return null;
  const what = count === 1 ? `"${(tree.files[0] ?? tree.folders[0]).name}"` : `${count} items`;
  showToast(`Uploading ${what} to ${channelLabel(workspaceId, channel)}.`);
  const client = workspaceApi(workspaceId);
  try {
    if (channel.type === "files") {
      const api = client.plugin("files");
      const { rows } = await api.call<{ rows: { name: string }[] }>("list", { channel_id: channel.id, folder_id: null });
      const place = folderUploadPlace(workspaceId, channel.id, null);
      const ids = await uploadTree(api, place, channel.id, null, tree, new Set(rows.map((row) => row.name)));
      if (ids.length) playSound("upload-done");
      return null;
    }
    const api = client.plugin("code");
    const entries = await expandZips(entriesOf(tree));
    const result = await importFiles(api, workspaceId, channel.id, null, entries, (folder) => listChildren(api, channel.id, folder), () => {});
    if (result.ids.length) playSound("upload-done");
    return result.failed ? `${result.failed} files were skipped.` : null;
  } catch (e) {
    playSound("error");
    throw e;
  }
}
