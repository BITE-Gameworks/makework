// An audio channel on disk: the library's sounds as files and their credits. Read only.
import type { Row } from "../../../api/types";
import { creditsText } from "../../../core/credits";
import { outputHash } from "../../diskKit";
import type { DiskEntry, DiskLayout } from "../../types";
import { creditsWithLinks, isAudioFile, tables, toClip } from "./model";

const extensions: Record<string, string> = {
  "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/mpeg": ".mp3", "audio/ogg": ".ogg", "audio/flac": ".flac", "audio/mp4": ".m4a", "audio/aac": ".aac", "audio/webm": ".webm",
};
const creditsFile = "CREDITS.md";

export const soundDisk: DiskLayout = {
  about: "The library's sounds as files, with their makers, licenses and sources in `CREDITS.md`. Read only: changes here are not taken back. Add sounds with the `makework` MCP server's sound_add, sound_add_found or sound_generate tools.",
  entries({ rows, name, channel }) {
    const clips = rows("sound", tables.clips).filter((r) => r.deleted !== true).map((r) => toClip(r as Row));
    name([], "credits", creditsFile);
    const entries: DiskEntry[] = [];
    for (const clip of clips) {
      const file = isAudioFile({ name: clip.name, mime: "" }) ? clip.name : `${clip.name}${extensions[clip.mime.split(";")[0]!] ?? ""}`;
      const path = [name([], `clip:${clip.id}`, file)];
      const hash = outputHash(clip.url);
      if (hash) entries.push({ path, hash });
    }
    if (clips.length) entries.push({ path: [creditsFile], text: creditsText(`Sounds in ${channel.name}`, clips.flatMap(creditsWithLinks), true) });
    return entries;
  },
};
