// What language servers ask the editor for (workspace/configuration), answered as the VS Code extension for each
// server answers with its default settings. Only Python's differ from the servers' own defaults: the Python extension
// gives the server the project's virtual environment as its interpreter, so installed packages resolve.
import type { ProjectFiles } from "./typescript/client";

// Where the Python extension finds a project's virtual environment, in its order.
const venvFolders = [".venv", "venv", "env", ".env"];

export type ServerSettings = (section: string | undefined) => unknown;
const defaults: ServerSettings = () => null;

export async function serverSettings(serverId: string, folder: string, files: ProjectFiles, windows: boolean): Promise<ServerSettings> {
  if (serverId !== "python") return defaults;
  const bin = windows ? "Scripts" : "bin";
  const program = windows ? "python.exe" : "python";
  const found = await files.load({ list: venvFolders.map((name) => [name, bin]), deep: [], read: venvFolders.map((name) => [name, "pyvenv.cfg"]) })
    .catch(() => ({ lists: {}, files: {} } as Awaited<ReturnType<ProjectFiles["load"]>>));
  const venv = venvFolders.find((name) => typeof found.files[`${name}/pyvenv.cfg`] === "string"
    && !!found.lists[`${name}/${bin}`]?.some((entry) => !entry.dir && entry.name === program));
  if (!venv) return defaults;
  const pythonPath = [folder, venv, bin, program].join(windows ? "\\" : "/");
  return (section) => (section === "python" ? { pythonPath } : null);
}

// Whether a change in the run folder can change a server's answers (a virtual environment made or removed).
export const changesSettings = (serverId: string, path: string[]) => serverId === "python" && venvFolders.includes(path[0]) && path.length <= 3;
