import { formatBytes } from "../../../core/time";
import { counted, live, newest, tally, writers } from "../../overviewKit";
import type { OverviewProvider } from "../../types";

export const codeOverview: OverviewProvider = async (context) => {
  const entries = newest(live(await context.rows("code_files")), "updated_at");
  const runs = live(await context.rows("code_runs"));
  const files = entries.filter((e) => e.kind === "file");
  const size = files.reduce((sum, f) => sum + Number(f.size ?? 0), 0);
  return {
    content: [
      { title: "Files", items: files.map((f) => ({ title: String(f.name), icon: "code-file", target: { kind: "file", id: f.id } })) },
      { title: "Run configurations", items: runs.map((r) => ({ title: String(r.name), icon: "play" })) },
    ],
    stats: [
      counted(files.length, "file"), counted(entries.length - files.length, "folder"), counted(runs.length, "run configuration"),
      ...(size ? [{ value: formatBytes(size), label: "in total" }] : []),
    ],
    members: tally(writers(entries)),
    contribution: "file",
  };
};
