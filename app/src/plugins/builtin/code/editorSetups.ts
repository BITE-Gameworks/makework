// How other programs open their files in the code editor (`makework --code`, electron/codeArgs.js), as their settings ask
// for it.
export interface EditorCommand { program: string; args: string[] }
interface EditorSetup {
  id: string;
  label: string;
  where: string;
  fields(command: EditorCommand): [name: string, value: string][];
}

const quoted = (text: string) => (/[\s"]/.test(text) ? `"${text.replaceAll('"', '\\"')}"` : text);
const line = (...parts: string[]) => parts.map(quoted).join(" ");

export const editorSetups: EditorSetup[] = [
  {
    id: "godot", label: "Godot (GDScript)",
    where: "In Godot: Editor > Editor Settings > Text Editor > External. Turn on Use External Editor.",
    fields: ({ program, args }) => [["Exec Path", program], ["Exec Flags", `${line(...args)} {project} --goto {file}:{line}:{col}`]],
  },
  {
    id: "godot-csharp", label: "Godot (C#)",
    where: "In Godot: Editor > Editor Settings > Dotnet > Editor. Choose Custom as the External Editor.",
    // Godot counts lines and columns from 0 here.
    fields: ({ program, args }) => [["Custom Exec Path", program], ["Custom Exec Path Args", `${line(...args)} {project} --zero-based --goto {file}:{line}:{col}`]],
  },
  {
    id: "other", label: "Another program",
    where: "It takes the arguments VS Code does: a folder, files, and --goto with a file, its line and its column. Write the last three the way the program does.",
    fields: ({ program, args }) => [["Program", program], ["Arguments", `${line(...args)} FOLDER --goto FILE:LINE:COLUMN`]],
  },
];
