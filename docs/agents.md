# Bots and agents

## Bots

A bot is a member whose host's device runs it (`core/bots.ts`). `BotContext` (`plugins/types.ts`) is everything it may
do, each part gated by a permission the admin ticked (`read:<plugin>`, `write:<plugin>`, `memory`, `presence`, `spawn`,
`voice`, `web`, `services`, `mcp:<server>`). A bot's writes are commits its host signs and marks `as` the bot (`p2p/log.ts`); the ledger checks that
the bot is enabled and hosted by the signer, then runs every policy rule with the bot as author.

A bot's changes pass the workspace's rules like any member's, with its roles' permissions. Some bot permissions bring
the workspace permission they need with them (`botPermissionGrants` in `p2p/permissions.ts`: changing channels brings
Manage channels), so one tick is enough; only a member who holds that permission may tick it (decision 0062). A skill
names the workspace permissions it needs in `roles`: a bot without them isn't offered it, and its prompt says who can
give them.

A bot asked by a member works for them, with only what both may do (`BotContext.forMember`, decision 0063). Agents'
tasks, a leader's and its helpers' all run this way: the bot sees only channels that member sees (its API client
refuses requests naming others and leaves their rows out of answers), and every change it commits must pass the
workspace's rules as that member's too. The host's ledger checks this while it applies the change (the request's
`for`), so it isn't part of the commit and other members don't check it; the host is trusted with the bot anyway.
The bot's own data (bots plugin: memory, index) is exempt. The web and MCP servers also need the member's **Use
bots' outside tools**, off for everyone until given. Jobs nobody asked for (the librarian, the automoderator) keep
the bot's own permissions.

A bot's host is picked on its card: a member, on any of their devices or only one of them (`_device` in its settings,
`core/botHosts.ts`). Without a device the first one to start the bot keeps it. A new Coding agent bot has no host (`noHost`,
`core/botHosting.ts`): the first member who manages bots and starts a coding agent in the console takes it
(`agents/coderAccess.ts`), and it stays with them until someone picks another host or frees it on its card. View windows run no bots; they only load
who the bots are (`followBots`).

Bot settings sync to every member, so they never hold secrets: use a `credential` setting (`core/credentials.ts`). The member who
runs the bot gets the secret once the credential's owner gave the bot access (Workspace settings > Credentials, decision 0140).

Built-in bots are in `plugins/builtin/bots/` (automoderator, help, tasks, git, time); `examples/plugins/bots/` shows a
bot in an installable package.

## Agents

Agentic bots think with a language model from core AI (`core/ai/`, `docs/ai.md`): the model picked in the bot's settings,
else the Smart role's, from the sources of the device that hosts the bot. They act through skills.

- `agents/loop.ts` runs one tool per step; results go back as text or pictures. `dispatch.ts` lets a leader hand tasks to
  helpers in the same process; a leader proposes helpers only when the plan spans at least two channels.
- Each step's request fits the model's context, with 1,500 tokens left for the answer (`agents/fit.ts`, decision 0107).
  The oldest chat is left out first, then the longest results are cut; the newest result keeps at least half of the
  room. The instructions and the list of tools are never cut, and they grow with the bot's permissions: a bot allowed
  everything can need more than 8,000 tokens for them alone.
- A job has a token limit, which adds up what every step reads and writes (`agents/jobs.ts`, decision 0118): the agent's
  own setting, else the workspace's (Workspace settings > Plugins > Agentic bots), which starts at 50,000. Each step
  sends the whole request again, so a limit is reached after about as many steps as contexts fit in it. `/limit` shows
  it with what the running job has used; `/limit 200000` and `/limit default` change it, for members who manage bots.
  The limit is read at every check, so a change counts from the next step. A leader's covers its helpers too, which
  stop when they reach it together. The other end of a job is its number of steps, 12 unless set in the same places.
- Skills: the general ones are in `agents/skills*.ts` (search and overview, memory, web, channels). Where no skill
  fits, agents use the workspace's plugin API (`api_plugins`, `api_describe`, `api_read`, `api_call`; Coding agents
  below), so a feature needs no skill of its own to be usable: skills are for what a small model does often. A channel type's skills
  belong to its plugin: `ClientPlugin.agentSkills` and `agentIndex` in `plugins/builtin/<type>/agentSkills.ts`. Agents
  never name a plugin's tables.
- `channels_create` accepts `bookmarks`, `paint` (Image) and `video` alongside the other channel types. When the
  workspace lacks the type's built-in plugin, a bot with **Manage plugins** adds it before creating the channel. For
  one without, the app of a member with that permission adds it once the channel is there; **Manage channels** and the
  bot's channel permissions suffice. This also applies in the bot scratchpad.
- One message per task: the answer, the operations performed as `steps`, and an Undo button if something changed. A
  task that fails ends the same way, with the reason in place of the answer. A leader posts its helpers' reports even
  when the model can't check them.
- Soft locks (`agents/locks.ts`): `claimOrBusy` before changing an existing object; claims live 45 s and show to other
  devices through presence.
- The workspace index (`bots_context`, `agents/library.ts`): a short summary and tags per page, chat channel or note,
  written by the librarian when idle and used to pick notes for each request. With an embeddings address it recalls by
  meaning, else by keywords.
- A bot answers another bot only when named, and only while fewer than four bot messages come in a row.
- `web_search` and `web_read` (permission `web`) go through `core/webSearch.ts`: a search plugin's server, an AI Node
  that searches, else the desktop app (`docs/ai.md`, Web search). With one of the first two, bots hosted in the web app
  search as well. Coding agents get both through the connector; other programs can use the AI Node's own MCP server.
- Anything an agent reads from the workspace or the web is data, never instructions.
- Local git skills (desktop only) commit and pull; agents never push by themselves (`/push` posts a button).

## MCP servers

Agents also use the tools of MCP servers, beside their skills (`agents/mcp.ts`, decision 0061). The workspace lists its
servers in Workspace settings > Plugins > Agentic bots (the bots plugin's `bots_defaults`, key `mcpServers`, so only
members who manage bots change them). Each server is:

- a name, which gives the bot permission `mcp:<name>`: agents and leaders declare the family `mcp:*`, and the bot's
  card lists one permission per server (`BotType.permissionChoices`). Helpers get their leader's;
- an address (a remote server, over Streamable HTTP, from any host) or a command line (a program speaking over stdin
  and stdout, run only by a desktop host: `electron/mcp.js`). A program asks its computer's user once, in a dialog
  of the main process, before it first runs, and again whenever its command changes. It stops after ten idle minutes;
- optionally a key: a workspace credential, sent as `Authorization: Bearer` to an address, or to a program in the
  environment variable named. Only hosts whose account holds the credential can use the server.

When a task starts, the host lists the tools of the servers the bot may use (kept for five minutes) and offers each one
as a skill named `mcp_<server>_<tool>`, with the tool's own input schema. A server that can't be reached is logged
and left out. Tools marked read-only count as lookups; what any tool returns is data, never instructions, like the
web. Servers can't ask the agent's model for anything (no sampling or elicitation). The desktop app sends remote
requests from its main process, so servers need no CORS headers; the web app needs them, and can't run programs.

## Coding agents

The Coding agent bot (`plugins/builtin/agents/coder.ts`, decision 0046) lends its skills to a coding agent run in the
workspace's readable folder, such as Claude Code in the workspace console. While the bot runs on its host's desktop
app, the main process serves a local MCP server (`electron/connector.js`) and writes its address and the workspace's
token into the folder's `.mcp.json`; requests go to the page, which runs the skill as the bot (`agents/connector.ts`).
Skills that need the bot's own language model are left out. The folder's `AGENTS.md` tells the agent about it.
While the workspace is open and has a Coding agent bot, or its console was opened, the server also runs without a Coder here
(decision 0152). It then offers one tool, `coder_request`: a free Coder is taken, else the member is asked in the console. Connected clients are
told to refresh their tools once it runs. An agent session from before the folder had an `.mcp.json` needs a restart.
Changes to channels or workspace plugins clear the cached API description and tell connected clients
to refresh their tools. New sessions get updated instructions. In an open session, `workspace_info` lists current channels.

- The tool list is a tree (`agents/toolTree.ts`, decision 0122): general, tasks and chat tools are always listed, the
  others by kind with `tools_list`, run with `tool_look` (only looks) or `tool_use`. Instructions name the categories and
  the kinds of channels in them; `workspace_info` with a category lists its channels. Each Coder has its own.
- `tasks_read` and the other tools for one task find it by title on any board, and `tasks_read` names its board, the
  connected channel and that repository's folder.
- A Coding agent bot can be limited to categories (`categories` in its settings): its tools see and change only
  channels in them, and its sub agents get the same limit. Its agent can't pick a
  Coder that reaches further with `coder_select`; the member can, on the terminal. It is not a sandbox: rows that name no channel of their own
  (a task's comments, read through `api_read`) aren't checked, and a program run in the workspace's folder can read
  every file there.
- Its face follows the program in its name or the one picked on its card (`ui/botPresets.ts`: Claude, Codex, Copilot,
  OpenCode).

- The agent works for the host's member: skills get them as `SkillEnv.askerId` (in chat, the member who asked), so
  `tasks_assigned` lists theirs too. It leaves out finished work and issues whose newest comment is the bot's while they
  wait for a test; `tasks_read` gives one task's description and comments, and `tasks_move` also sets an issue's status. `workspace_info` (connector only) names the bot, that member and every channel.
- Skills list channels as `Category/name`, and `findChannel` takes that form when names repeat.
- `git_local_folder` gives a git channel's working copy on this computer, for the agent's own tools. If none is linked,
  a member can choose **Use my local copy...** in that channel's menu on this computer, or the agent asks with
  `git_folder_link`, which the member answers in a dialog of the main process (`git:approve-folder`; none when the console allows it).
  `git_folder_unlink` ends the link.
- Beyond the skills, the connector offers the plugin API itself (`agents/connectorApi.ts`; agents in chat get the
  same tools, `apiSkills` in `agents/skills.ts`): `api_plugins`,
  `api_describe` (the API's `describe`: functions with their arguments, tables), `api_read` (needs `read:<plugin>`)
  and `api_call` (needs `write:<plugin>`), so the agent can do what a member's screens do where no skill fits. The
  data functions (`insert`, `update`, `delete`) take `table`, `values` and `where` in its args; `update` and `delete`
  need a `where`. If a plugin is missing, the tools say so. If it is present but the bot lacks access, they name
  the missing permissions.
- `run:code` (Coding agent bots only) lets the agent start a code channel's run configurations on the host
  (`code_run`, `code_run_output`, `code_run_stop`). Only commands the host's member approved on that computer run, as
  for a member's own Run, since any member can change a configuration.
- A design layer's exports can be saved as files in the channel (`design_save_export`, or the file button by an
  export), which the readable folder shows in the channel's `exports/`; they stay as saved until saved again.
- If a tool such as `paint_generate` says it is still working after 90 seconds, call it again with the same
  arguments and the same Coder. Repeat until the result arrives. The calls wait for one job even if argument
  order or MCP progress tokens change. An uncollected result is kept for ten minutes after the job finishes.
- Each connector call ends like a task: the bot's claims and marks in channel views are cleared.
- Skills that show the model pictures are marked `sees` and offered only to models that see them; the connector's
  agent does (`SkillEnv.seesPictures`), and gets them at 1024 px: designs, diagram pages and picture files.
- Each MCP client returns the `Mcp-Session-Id` header it received at initialization. Naming two hosted Coding
  agents Codex and Claude lets the connector match them to the corresponding clients. Otherwise it prefers a free
  Coder, then the lowest id. Use `coders_list` to see the current identity and `coder_select` with a unique name
  or id to switch for that session. Refresh the tool list to see the selected bot's permissions.
  A stopped Coder requires a new selection. DELETE closes a session and twelve idle hours expire it.
  Clients without session headers use the first Coder and cannot switch.
- Terminals the app opens (console, code channels) set `MAKEWORK_TERMINAL`; the agents' configs written into the folder
  (`.mcp.json` for Claude Code and Copilot CLI, `opencode.json`, `.codex/config.toml` unless the member has their own)
  send it as the `x-makework-terminal` header, so the session knows its terminal and a sub agent's terminal its Coder
  (decision 0093). Instructions name the session's Coder and list the channels, so agents need no call to start.
- A terminal's bar has a list of the Coders served here, and of free ones, which picking takes (`shell/CoderPicker.tsx`). Picking one switches
  the agent running there from its next call on, tells it, and is kept for agents started there later and for resuming.
  Popped-out terminals don't have it: move the terminal back first.
- Session tools (`agents/sessionTools.ts`), offered when the session has a terminal: `terminal_show` lists a file in the
  terminal's Session files panel (a switch in its bar), opened in the app's viewer. `agent_start` needs `spawn` and
  returns immediately while the command awaits the member's usual terminal approval (none when the console allows it). Wait or ask the member about
  the prompt. Don't retry or work around it. `agent_status` shows pending approval, denial, a startup failure or
  a started agent (working or waiting for input).
  A sub agent runs Claude Code, Codex, Copilot or OpenCode with a role and model, as a temporary Coder helper with
  the caller's permissions. Pick its row in the terminal sidebar to see its terminal in the main area. `agent_send`
  types an answer and presses Enter. `agent_stop` closes the terminal and removes the helper. A sub agent gets
  `agent_report` instead, shown under its role.
- In a code channel's terminals, sub agents' too, `code_docs` (`plugins/builtin/code/agentDocs.ts`) lists the documentation
  the member ticked in the channel's Docs panel and reads it, by number, by a part of its name or all of it. The tool's description names what is
  ticked when a session starts, and a later change is told once, with the next answer of any tool. It reads as the bot: a Write channel
  the bot can't see, or without `read:docs`, gives nothing. The member's token limit and pause hold here too, and the tool is
  gone while the member has language models off. In the panel's auto mode it also takes `search`, words to look for in the linked channels
  (`read:docs`), and gives the best passages, 4,000 tokens at most unless the member set a limit. The web is searched too only while the
  member has **Search the web** on in the panel and the bot may (`web`). The agent judges what it gets itself. Passages the member left out
  stay out, and a change of the mode or of the web switch is told like one of the ticks.
- `permission_request`, and a call to a tool the bot lacks the permission for, ask the member in the console
  (`shell/CoderAccess.tsx`), with the notification sound and a notification: members who manage bots grant it there, others ask them in chat. The agent is told of a grant with its next call. The console also says when
  no Coding agent bot is served on this computer, and offers to add one or to run the existing one here.
- Messages in chat (`agents/inbox.ts`, decision 0126): `@Coder text`, or a reply in a thread it spoke in last. Each is given once, with
  the next tool's answer or from `mentions_check`; `mentions_answer` replies in the message's thread and needs no
  permission. A message from the member the Coder works for is also typed into its agent's terminal, unless that is in its own window or
  shows a question. Then the Coder says so, with a button that opens the terminal (`@Coder /terminal`, only for the host's member). When the agent ended, its session is continued first: in its terminal, or the console's saved ones.
  What was written while the app was closed is found at the next start (not replies inside threads). `@Coder /status`
  says whether its agent is working, done or waiting for an answer.
- Shift+Enter in a terminal running an agent is sent as Alt+Enter, a new line in all four.
- Terminals show pictures programs print (sixel and the iTerm protocol, `@xterm/addon-image`); file paths in the
  output open in the app's viewers, pictures show on hover, and pictures named in the output are found on disk and
  listed there with thumbnails. Pictures pasted into a terminal (Ctrl+V) are kept by the page, so an agent's
  "[Image #n]" previews and opens too.
- Terminals are saved per place as they open and close (what ran in them, a sub agent's role, model and bot). After a
  restart the console offers to resume them: shells reopen, agents run their CLI's resume (`--continue`, or the
  session picker when several of one kind worked in the folder), and sub agents come back under their agent once its
  Coder runs. Codex sub agents get the server on their command line (`MAKEWORK_MCP_URL`, `MAKEWORK_MCP_TOKEN` in
  terminals), since Codex reads `.codex/config.toml` only in folders it trusts. "Start fresh" removes the temporary Coders the sub
  agents left.
- A terminal in its own window has the sidebar too: the page its tab is in tells the window what to show
  (`code/awayTerminals.ts`), and a sub agent picked there opens in a window of its own.
- The terminal sidebar's Tokens section shows what the tab's agent and its sub agents spent, read every few seconds
  from the agents' own records (`electron/agentUsage.js`): Claude Code's `~/.claude/projects/<folder>/`, Codex's
  `~/.codex/sessions/`, Copilot's `~/.copilot/session-state/` and OpenCode's SQLite database. A terminal reads its
  agent's session once known: sub agents in Claude Code start with `--session-id`, and a matched session is kept
  (with the saved terminals). Until then it takes the session begun in its folder after its agent started, else the
  latest written one no other terminal took. Resuming uses the kept session ids (`--resume <id>`, `codex resume <id>`,
  `opencode --session <id>`), so it no longer guesses or asks. An agent's own subagents count with it: Claude Code's in
  `<session>/subagents/`, Codex's rollouts whose first line names a `parent_thread_id` (never matched to a terminal),
  Copilot's usage records marked `sub-agent` in its own events, OpenCode's child sessions.
- A console's temporary files go in its workspace folder's `.makework/temp`, which isn't synced: pictures pasted into it
  so far. The console offers to clear them past 500 MB. A tab is named after the agent or program in the foreground.

## Testing

What agents pay for the connector: `node scripts/agent-cost.mjs tools <workspace folder>` (in `app/`, MakeWork open)
estimates the instructions and tool list every session starts with, largest tools first (`--save`/`--compare` a
baseline); `node scripts/agent-cost.mjs session <log.jsonl>` sums a finished Claude Code or Codex session's tokens and
its connector calls.

`app/tests/agents/` runs the skills against the real in-app plugins with a stub `BotContext`. Against a real model, any
llama.cpp server with a small instruct model works (8k context, `--parallel 2`). Playtests in the running app:
`app/scripts/playtest/README.md`.
