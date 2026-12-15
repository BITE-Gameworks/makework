# Bots and agents

## Bots

A bot is a member whose host's device runs it (`core/bots.ts`). `BotContext` (`plugins/types.ts`) is everything it may
do, each part gated by a permission the admin ticked (`read:<plugin>`, `write:<plugin>`, `memory`, `presence`, `spawn`,
`voice`, `web`, `mcp:<server>`). A bot's writes are commits its host signs and marks `as` the bot (`p2p/log.ts`); the ledger checks that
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

Bot settings sync to every member, so they never hold secrets: use a `credential` setting (`core/credentials.ts`).

Built-in bots are in `plugins/builtin/bots/` (automoderator, help, tasks, git, time); `examples/plugins/bots/` shows a
bot in an installable package.

## Agents

Agentic bots think with a language model from core AI (`core/ai/`, `docs/ai.md`): the model picked in the bot's settings,
else the Smart role's, from the sources of the device that hosts the bot. They act through skills.

- `agents/loop.ts` runs one tool per step; results go back as text or pictures. `dispatch.ts` lets a leader hand tasks to
  helpers in the same process; a leader proposes helpers only when the plan spans at least two channels.
- Skills: the general ones are in `agents/skills*.ts` (search and overview, memory, web, channels). Where no skill
  fits, agents use the workspace's plugin API (`api_plugins`, `api_describe`, `api_read`, `api_call`; Coding agents
  below), so a feature needs no skill of its own to be usable: skills are for what a small model does often. A channel type's skills
  belong to its plugin: `ClientPlugin.agentSkills` and `agentIndex` in `plugins/builtin/<type>/agentSkills.ts`. Agents
  never name a plugin's tables.
- One message per task: the answer, the operations performed as `steps`, and an Undo button if something changed.
- Soft locks (`agents/locks.ts`): `claimOrBusy` before changing an existing object; claims live 45 s and show to other
  devices through presence.
- The workspace index (`bots_context`, `agents/library.ts`): a short summary and tags per page, chat channel or note,
  written by the librarian when idle and used to pick notes for each request. With an embeddings address it recalls by
  meaning, else by keywords.
- A bot answers another bot only when named, and only while fewer than four bot messages come in a row.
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

- The agent works for the host's member: skills get them as `SkillEnv.askerId` (in chat, the member who asked), so
  `tasks_assigned` lists theirs too. It leaves out finished work and issues whose newest comment is the bot's while they
  wait for a test; `tasks_read` gives one task's description and comments, and `tasks_move` also sets an issue's status. `workspace_info` (connector only) names the bot, that member and every channel.
- Skills list channels as `Category/name`, and `findChannel` takes that form when names repeat.
- `git_local_folder` gives a git channel's working copy on this computer, for the agent's own tools.
- Beyond the skills, the connector offers the plugin API itself (`agents/connectorApi.ts`; agents in chat get the
  same tools, `apiSkills` in `agents/skills.ts`): `api_plugins`,
  `api_describe` (the API's `describe`: functions with their arguments, tables), `api_read` (needs `read:<plugin>`)
  and `api_call` (needs `write:<plugin>`), so the agent can do what a member's screens do where no skill fits. The
  data functions (`insert`, `update`, `delete`) take `table`, `values` and `where` in its args; `update` and `delete`
  need a `where`.
- `run:code` (Coding agent bots only) lets the agent start a code channel's run configurations on the host
  (`code_run`, `code_run_output`, `code_run_stop`). Only commands the host's member approved on that computer run, as
  for a member's own Run, since any member can change a configuration.
- A design layer's exports can be saved as files in the channel (`design_save_export`, or the file button by an
  export), which the readable folder shows in the channel's `exports/`; they stay as saved until saved again.
- Each connector call ends like a task: the bot's claims and marks in channel views are cleared.
- Skills that show the model pictures are marked `sees` and offered only to models that see them; the connector's
  agent does (`SkillEnv.seesPictures`), and gets them at 1024 px: designs, diagram pages and picture files.
- Each MCP client returns the `Mcp-Session-Id` header it received at initialization. Naming two hosted Coding
  agents Codex and Claude lets the connector match them to the corresponding clients. Otherwise it prefers a free
  Coder, then the lowest id. Use `coders_list` to see the current identity and `coder_select` with a unique name
  or id to switch for that session. Refresh the tool list to see the selected bot's permissions.
  A stopped Coder requires a new selection. DELETE closes a session and twelve idle hours expire it.
  Clients without session headers use the first Coder and cannot switch.

## Testing

`app/tests/agents/` runs the skills against the real in-app plugins with a stub `BotContext`. Against a real model, any
llama.cpp server with a small instruct model works (8k context, `--parallel 2`). Playtests in the running app:
`app/scripts/playtest/README.md`.
