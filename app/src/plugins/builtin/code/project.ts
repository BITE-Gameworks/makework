// The project a channel's files were imported from on this device: a folder in ~/MakeWork/Repositories, by its name.
// The channel's terminals start there, so its git repository and what is installed in it are at hand.
import { desktop } from "../../../core/desktop";
import { readJson, writeJson } from "../../../core/storage";
import type { ImportEntry } from "../docs/transfer";

const projectKey = (place: string) => `code.project.${place}`;
export const projectOf = (place: string) => readJson<string | null>(projectKey(place), null) ?? undefined;
export const rememberProject = (place: string, project: string) => writeJson(projectKey(place), project);

// The project imported entries come from, the last one when folders of several were imported; null when they come
// from elsewhere. Files imported without their folder name no project. Ask before .zip files are unpacked: what was in
// them has no place on disk.
export async function importedProject(entries: ImportEntry[]): Promise<string | null> {
  const folders = new Map(entries.filter((entry) => entry.path.length > 1).map((entry) => [entry.path[0], entry]));
  let project: string | null = null;
  for (const { file, path } of folders.values())
    project = await desktop?.code?.projectOf(file, path.length - 1).catch(() => null) ?? project;
  return project;
}
