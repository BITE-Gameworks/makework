# Desktop, browsers and operating systems

What the desktop app (`app/electron/`) and the different platforms need. Read this before touching `electron/` or disk
paths.

## Profiles and processes

- Installed builds use `~/.config/makework` (`%APPDATA%\makework`), dev runs `makework-dev`, test instances their
  `--user-data-dir`. One running copy per profile (`requestSingleInstanceLock`): a second start focuses the first.
  The Flatpak has its own profile (see Linux), so moving between it and the AppImage or a package starts from another
  profile: other sign-ins, and other channel folders (git channels offer the copies they find, see Git working copies).
- Electron's `app.isPackaged` is true for any executable not named electron(.exe), so the main process asks
  `installed` (`electron/installed.js`) instead; lint rule `is-packaged`.
- Vite only reloads the page; the main process and preload load at start. `dev:desktop` restarts Electron when
  `main.js` or `preload.cjs` change; otherwise the page calls IPC the main process lacks ("No handler registered").
  Show desktop errors with `desktopError(e)` (`core/desktop.ts`).
- A packaged build has no terminal: the page's console goes to `<userData>/logs/main.log` (rotated at 2 MB), turned on
  in dev with `MAKEWORK_LOG=1`. Ctrl+Shift+I opens DevTools.
- Never move a whole file through IPC or into one ArrayBuffer: Chromium kills the page for IPC messages over about
  128 MB and `fs.readFile` stops at 2 GiB. Use `core/stream.ts` chunks and `mwc://content/<hash>`.

## Git working copies

- The page reads only git folders the user picked in the dialog (`<userData>/git-folders.json`), through one handler
  per operation in `electron/gitOps.js`; nothing runs git with arguments from the page.
- A picked folder's checked-out submodules join that list when the page asks for them (`git:submodules`): main finds
  them from the folder's own last commit and checks each is a repository of its own inside it, never taking a path
  from the page.
- `git:clone` clones a repository from its link (whole history, no submodules: `git:prepare-submodules` brings those)
  into a folder the page names, which must be missing or empty, never a link, and directly inside
  `~/MakeWork/Repositories` (`MakeWork-dev` in dev runs) or a folder the user picked this run (`git:pick-clone-parent`).
  It signs in like fetch, with the channel's host connection or a token typed for that import, and the new folder joins
  `git-folders.json`.
- `git:prepare-submodules` clones the missing ones (only into a missing or empty folder, never through a link, always
  with git's plain checkout so a repository's own `update` command never runs) and puts each one that is on no branch
  on its branch, made at its commit or switched to only when it is at that commit, so no file changes. Opening a
  channel and importing do it; the background watch only reads.
- Work in a repository never touches its submodules' folders: switching branches and reverting pass
  `--no-recurse-submodules`, merges don't recurse, and fetch and push pass `--recurse-submodules=no`, whatever the
  user's `submodule.recurse` (decision 0089). So a submodule that is at another commit than the one recorded, or has
  changes inside, doesn't stop a pull, merge, switch or revert (`blockingPaths`, also `git:status`'s `blocking`); only
  a staged submodule commit does. A stash can't hold a submodule, so stashing leaves them out.
- A channel without a working copy here, or whose folder is gone, gets the copies of its repository already on this
  computer (decision 0057): `git:local-copies` looks at the folders in `git-folders.json` and the plain folders directly
  in `~/MakeWork/Repositories`, and returns each repository's top folder with its origin; the page matches the origin.
  A found folder joins `git-folders.json` only when the user chooses it (`git:use-copy`, which checks it is one of
  those again). Each channel's folder here is in the page's storage (`mw.git.folder.<workspace>:<channel>`).
- A picked folder that is gone (moved, deleted, a drive not connected) is refused as such before git runs: git itself
  fails the same way for a missing working folder as for a missing git.

## Terminal approval

Starting a terminal or running a command offers one-time approval, persistent approval and Cancel.
Run again checks the same approval, including in a separate terminal window. Persistent approval
covers the exact command and shell in that channel or workspace console, even when the files change.
The console's dropdown lets a workspace's terminals and sub agents start, and its agents link repository folders, without asking, until the app closes or always
(`createTerminalTrust`, decision 0155). Language servers, MCP servers, browser extensions and builds still ask.
The first run after upgrading asks again because earlier prompts did not explain persistence.

## Folders and files opened in place

- *Open* in a code channel's explorer, or dropping a folder or file on the view, opens it in place of the shared files, for
  this channel on this device (decision 0134). `electron/codeFolders.js` keeps what is open in `code-folders.json` and does all
  reading and writing, by path segments inside the open folder or the number of a file opened alone.
- `codeTools.folder` is then the open folder, so search, language servers, TypeScript, runs, terminals and the watch work there.
  `codeTools.sync` refuses. The manifest and the C# project the app makes stay at the run folder's place, never beside the
  person's files.
- Unsaved texts are in `code-drafts/`, one file each, until they are saved or dropped.
- Deleting uses the system's trash; where that fails on Linux, the app moves the file to the home folder's trash itself
  (`electron/homeTrash.js`).
- The Flatpak refuses folders outside the home folder: it sees them only at a path of its own, which programs on the computer
  can't use.
- Find in files looks at what git doesn't ignore, or outside a repository at everything but `node_modules`.
- `MAKEWORK_TEST_CODE_FOLDER` and `MAKEWORK_TEST_CODE_FILE` replace the picker in automated checks.

## The code editor for other programs

- `makework [--code] [folder] [files] [--goto file:line:column]` opens the code editor's own window (decision 0150). `electron/codeArgs.js` reads
  the arguments, also `-g`, `--line`, `--column` and `--zero-based`; the code plugin's settings show the lines for Godot and for other programs.
  The program is `makework` from a deb or rpm, the `.AppImage` file, `MakeWork.exe`, or `flatpak run com.makework.app`.
- Any folder or file is for the editor, also without `--code`: a whole path, or the name of something that is there. The main window neither
  opens nor comes forward for it. It does for `makework://` links and a start with nothing to open; `--code` alone opens an empty editor.
- Starting again (an update, a setting) leaves out what the app was started to open (`splitArgs`).
- On Windows, Electron ends a start that has arguments after one that looks like an address, which `a.gd:3:2` and `file://` do. Paths with a
  drive don't: pass whole paths, or such a file last.
- The program that starts the app hands it two things to get rid of: its working folder, which Windows lets nobody move or delete meanwhile, and,
  when it is an AppImage itself, its `APPIMAGE`, which restarts and updates would take for this app's file (`forgetOtherAppImage` in
  `relaunch.js`).
- `electron/codeEditors.js` keeps one window per folder and the files waiting for each. A file on its own goes to the window or channel that has
  its folder open, else to its project's folder (`.git`, `project.godot`, a solution and the like), else to a window without a folder. The page
  picks the channel and never names a path.
- `core/codeEditor.ts` picks the channels: the ones used last, else a joined workspace's channel with the folder open, else the folder's own
  workspace, which only this device has (`WorkspaceEntry.local`). Connecting to another channel takes unsaved texts along.
- A channel moves to the editor that connects to it, since two windows would each have unsaved texts of their own. `letGoOfChannel` in
  `main.js` first asks the main window and the channel's pop-outs to drop it (`letGoOf` in `core/keptViews.ts`), which writes their unsaved
  texts down, then closes the pop-outs. Their terminals go on in the editor (`handTerminals` in `codeTools.js`); the main window keeps its own.
  A main window that opens later leaves out the tabs and pop-outs of channels an editor shows.
- An editor window is a view window: calls, notifications and bots stay with the main window. Links to other channels open there. Closing the
  main window leaves editors open.
- KDE on Wayland shows a new window in front, but only highlights an open one in the taskbar when another program asks for it. A window rule
  changes that (class `makework`, *Focus stealing prevention*: Force, None), and the setup text says so there (`needsKdeRule`). Through
  XWayland the open window comes to the front by itself.
- GDScript's language server is the running Godot (`runningServers` in `codeTools.js`), reached only on this computer.

## Where a code channel's terminals start

- In the folder open in the channel, if there is one.
- Otherwise in the channel's run folder, unless its files were imported from a project: a folder directly in
  `~/MakeWork/Repositories` (`MakeWork-dev` in dev runs). Then new terminals start in that project's folder, with its git
  repository (decision 0116). Runs always use the run folder, which the run menu's "New terminal in the run folder" opens too.
- Importing a folder (picked or dropped, the project or any folder in it) sets the project, for this channel on this
  device (`code/project.ts`); the last project imported wins. Importing it again sets it too, without adding files whose
  names are taken.
- The page never sees or names a path. The preload script hands main the path of an imported file (`code:project-of`), main
  answers with the project's name, and `term:start` takes that name and finds the folder again
  (`electron/projectFolders.js`). Real paths are compared, since `/home` is a link on some systems. A project that is gone
  means the run folder.
- Approval is kept per project and its dialog names the folder. Pictures pasted into such a terminal aren't kept as files,
  as a console's are: the folder is the member's own repository.

## The workspace console

- The terminal button in the channel list opens the workspace's console page (`shell/ConsoleView.tsx`): the code
  channels' terminals (node-pty in `electron/codeTools.js`, xterm in the theme) running the default shell in the
  workspace's readable folder. Main resolves that folder from the workspace's name (`term:start` with
  `workspaceName`); the page never names a path. Its shells keep running while other views are open.
- A workspace can have several consoles, each a tab with a shell of its own. "New console" is the + after the tabs, in
  the quick switcher and in the terminal button's right-click menu (`shell/consoles.ts`). With none open, the last two
  only show the page, which opens the first itself or offers to resume the last ones. Shells are numbered with the
  lowest free number ("Console 2"; `freeTitle` in `code/terminals.ts`, for code channels' terminals too). A tab named
  after a running program keeps its own title in its tooltip.
- Leaving a shell (`exit`, Ctrl+D) closes its terminal like its X does, here and in code channels: the tab, its sub
  agents, and its terminal window if it is out. Main decides it (`shellLeft` in `electron/codeTools.js`, sent as
  `closes` with the exit). A terminal stays, with its exit code, when its shell failed before anyone used it (no Enter
  or Ctrl+D was sent) or a signal ended it, and after a Run, whose output is still wanted. On the host from inside
  Flatpak a signal can't be told from an exit code, since flatpak-spawn reports both as one.
- Programs in terminals (consoles, code terminals, Runs, agents) leave one processor core to the app, so its windows stay
  smooth during a build (`electron/spareCore.js`, decision 0149). On Linux, in every package and on the host from inside
  Flatpak, they start through `taskset` on all cores but one, where there are at least four; without `taskset` they start
  as usual. On Windows they run below normal priority. Programs they start inherit both. "Keep MakeWork smooth" in the
  Code plugin's settings turns it off for terminals opened afterwards.
- Main keeps a terminal's last 256 KB as a list of pieces and gathers output for 8 ms before it goes to the page.
- The console toolbar selects a shell found on this device or the system default. The choice applies to new
  consoles in this workspace on this device and leaves code channel terminals alone. In the Flatpak those are the
  computer's shells and its user's login shell (Linux, below).
- Each pass writes `AGENTS.md` (and `CLAUDE.md`, which imports it) at the folder's root, so a coding agent started
  there knows it is in a MakeWork workspace: the channel folders and what edits in each do, from each layout's
  `about` (`DiskLayout`). Files outside `channels/` are not synced. Members' own notes for agents go in `NOTES.md`
  there, which both files point to and the app never writes, so `AGENTS.md` keeps being updated.
- An Audio channel's folder holds its library's sounds and a `CREDITS.md`, read only (`sound/disk.ts`).
- Flattened Image pictures and saved Design exports appear whenever the bytes are on this computer, including
  files saved by a bot before the channel was opened here. Remote files still follow the usual sync settings.
- An image added to an Image folder gets a canvas matching its pixel dimensions. The app reads the scanned
  file before adopting it. If it cannot read the dimensions, it leaves the file in place and reports the problem.

## Windows

- View windows (a tab popped out) and terminal windows: decision 0009. Only the main window owns account-wide effects.
  Window controls float over the top right corner; dragging uses `data-drag-region`, and anything layered over a drag
  region needs `-webkit-app-region: no-drag`.

## Linux

- Taskbars (KDE, GNOME) take the name and icon from the `.desktop` file matching the app id (`makework`), not the
  window. `dev.js` writes a hidden dev copy to `~/.local/share/applications`. Don't rename `productName`: user data
  lives under it.
- `dev:desktop` runs with `--no-sandbox` because Ubuntu's AppArmor blocks the sandbox for the unpackaged binary; the deb
  ships an AppArmor profile.
- Screen share sound: `electron/shareAudio.js` makes a PipeWire virtual source while sharing and links every other
  app's output into it, so the call itself isn't recorded. Without PipeWire sharing sound fails with a message. The
  Flatpak needs `xdg-run/pipewire-0` for `pw-dump` and `pw-link` (`pactl` alone makes a source nothing is linked to);
  they run as a "Manager" client, which WirePlumber lets link other apps' streams. Sandboxed apps report process ids
  from inside their sandbox, so inside Flatpak the app's own playback is told by its app id, not its process ids.
- Flatpak: `FLATPAK_ID` is set inside; its profile is under `~/.var/app/com.makework.app/`. The runtime has no git, so
  the bundle builds git itself (`build.flatpak` in `package.json`). Consoles, code terminals and Runs start on the
  computer itself, not in the sandbox (which has only bash and sh): `flatpak-spawn --host` (the
  `--talk-name=org.freedesktop.Flatpak` permission) on a terminal the app opens for each, so the host makes it the
  shell's controlling terminal (`electron/hostTerminal.js`, decision 0092). The shell list and the default (the user's
  login shell) are asked of the host; folders under the home folder have the same path there. Without the permission
  they stay in the sandbox and the console says so. Git still runs in the sandbox. Building it on Ubuntu 24.04 needs
  `kernel.apparmor_restrict_unprivileged_userns=0` and the Flathub remote added `--user`.
- Language servers, and the tools that install them (`go`, `npm`, `dotnet`), are looked for and run on the host the same
  way, without a terminal (`programs` and `start` in `electron/hostTerminal.js`, decision 0128). Only servers written for
  Node that the app downloads itself (Python's) run in the sandbox, on the app's own runtime. Without the permission all
  of them stay in the sandbox, and an install that needs a tool says how to give it.
- C#'s server needs the .NET SDK, which the app doesn't ship (decision 0152). It gets the one `dotnet` in a terminal belongs to,
  as `DOTNET_ROOT`: .NET programs don't look on `PATH`, so an SDK unpacked into a folder would be missed.
- clangd takes the C and C++ standard libraries' headers from the computer. Where it finds none, the app downloads them by itself
  (`electron/cHeaders.js`, decision 0133) into `language-servers/c-library` in its data folder and names them in clangd's
  environment. They are for checking code only: Run needs a compiler.
- Libraries linked beside a language server (`electron/codeLibraries.js`, decision 0151) are kept in `<userData>/code-libraries.json` as one path each.
  `electron/libraryFinders.js` finds what the language needs of them. Its servers and new terminals of code channels get that in variables, Pyright and
  Java's server also as a setting, and MSBuild from `<userData>/code-libraries.targets`. In the Flatpak a library outside the home folder can't be
  looked through: the host is asked whether it is there, and it is used as it is. Python's server runs in the sandbox, so such a library reaches
  only terminals.
- Web search's container runs outside the Flatpak's sandbox through the same permission, but only once the person allowed
  it (`docs/ai.md`, Web search and On one computer). A socket that both sides use goes into
  `$XDG_RUNTIME_DIR/app/<app id>`, which has the same path on both.
- See-through windows (Settings > Appearance, themes with `glass`) show the desktop sharp. On KDE, X11 windows get it
  blurred (`blurBehind` in `electron/background.js`, needs `xprop`); under Wayland, `"blurThroughXWayland": true` in
  `<userData>/desktop-settings.json` starts the app through XWayland for it.
- Packages: the rpm turns off `/usr/lib/.build-id` links; the deb recommends git.

## Windows (the operating system)

- The taskbar button comes from the Start Menu shortcut carrying the window's AppUserModelID.
  `electron/windowsShortcut.js` gives dev runs their own id and themed icon; `dev:desktop` runs `MakeWork-dev.exe` so
  Task Manager names it.
- A file something has open can't be deleted: the main process deletes through `removeOrDefer` (`electron/files.js`).
  Names written to disk go through `safeSegment` (device names, trailing dots, reserved characters).
- Windows and macOS file names ignore case: never have two modules whose names differ only in case.

## Updates

- `core/updates.ts` asks the main process for the version the download page offers (`latest.json`) and shows a notice
  and a button in Settings > About. Where the copy can update itself (`electron/update.js`: the Windows installer, an
  AppImage, a deb or rpm install) the button downloads that release's file from GitHub, checks its SHA-256 against
  the digest GitHub lists, installs it and restarts. The Windows installer runs silently once the app has quit and
  starts the new version (`--force-run`); deb and rpm install through `pkexec`, which asks for the system password.
  Flatpak and dev runs open the download page instead.

## Graphics and power

- Laptops with two GPUs: Settings > Application > Memory and graphics > Graphics card (`applyGpuChoice` in `electron/background.js`). "auto" asks
  for the low-power GPU on computers seen to have a battery. "On battery" comes from `powerMonitor`, not the Battery
  API.
- Display server, shown only in a Wayland session with XWayland (`displayServer`): "auto" runs on Wayland and starts
  again through XWayland only for AI graphics memory or blur; "x11" always starts through XWayland; "wayland" never
  does, keeping the card when graphics memory is left to AI and leaving blur out.
- Power saving (`core/power.ts`, automatic on battery) stops or slows decorations that keep redrawing.

## Browsers and media

- Google blocks sign-in in embedded windows: Electron uses the system browser (`google:sign-in`).
- Web pages in the app's window (`electron/sharedBrowser.js`) are `<webview>`s without Node, in sessions apart from the
  app's, with Brave's ad blocker. A page's new window opens in its place, and only within 5 seconds of a click or key
  there: a page in a browser channel can't lead everyone elsewhere by itself. The `<webview>` needs `allowpopups` for
  it, since Electron otherwise drops new windows before the main process hears of them.
- A view's private pages (`ChannelContext.showPage`, `plugins/desktopPages.ts`) have a session in memory, one per view,
  wiped when the view closes. They connect through a proxy in the app (`electron/publicProxy.js`) that looks names up
  itself and reaches only public addresses, WebRTC too, so a page can't get at this computer or its network, not even by
  a name that leads there. Where the system has a proxy set, that one is used. They may fill the screen and put text on
  the clipboard, nothing else. A file is saved only when someone clicked it, where they say. The app's shortcuts work in
  them (`shell/pageKeys.ts`). A hidden page is muted and its media paused; after 10 minutes it is let go, and loads anew
  when shown.
- Pages read for plugins (`ChannelContext.webPages`, `electron/webLookup.js`) come from public addresses only, checked at every
  redirect. A font is recognized by its first bytes, since servers name its type in many ways. A page read with its scripts
  (`electron/pageReader.js`) is done once its text stays the same and none of its scripts or data are on their way.
- WebKit (Safari, Epiphany) delivers microphone audio about 20 dB quieter and can't switch outputs; voice levels are
  relative (`voice/state.ts`). Create and resume an AudioContext synchronously in the click handler, and connect
  analysers through to the destination.
- Chromium only feeds a remote WebRTC stream into Web Audio while a media element plays it (muted is fine).
- HEVC plays only with hardware decoding; `ui/VideoPlayer` detects a picture-less video and offers "Convert to play
  here" (ffmpeg.wasm, `core/videoConvert.ts`, cached per content hash).
- Some headsets deliver speech very quietly: the sent mic is auto-levelled (`voice/micProcessing.ts`), slowly enough
  that a short loud sound doesn't turn the voice down.
- "incorrect password for overlapping room" or "handshake timed out" between current builds means two peers'
  handshakes got out of step, never a wrong password. Never make every peer leave and rejoin a room at the same moment
  (`rotateSecret` keeps the old hub as a recovery room; `applyRooms` waits a random delay before rejoining).
- Join timing shows in the console: `[sync] <workspace>: looking for members`, `first member found after N s`,
  `server data received after N s`.
