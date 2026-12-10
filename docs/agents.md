# Bots and agents

## Bots

A bot is a member whose host's device runs it (`core/bots.ts`). `BotContext` (`plugins/types.ts`) is everything it may
do, each part gated by a permission the admin ticked (`read:<plugin>`, `write:<plugin>`, `memory`, `presence`, `spawn`,
`voice`, `web`). A bot's writes are commits its host signs and marks `as` the bot (`p2p/log.ts`); the ledger checks that
the bot is enabled and hosted by the signer, then runs every policy rule with the bot as author.

Bot settings sync to every member, so they never hold secrets: use a `credential` setting (`core/credentials.ts`).

Built-in bots are in `plugins/builtin/bots/` (automoderator, help, tasks, git, time); `examples/plugins/bots/` shows a
bot in an installable package.

## Agents

Agentic bots think with a language model from core AI (`core/ai/`, `docs/ai.md`): the model picked in the bot's settings,
else the Smart role's, from the sources of the device that hosts the bot. They act through skills.

- `agents/loop.ts` runs one tool per step; results go back as text or pictures. `dispatch.ts` lets a leader hand tasks to
  helpers in the same process; a leader proposes helpers only when the plan spans at least two channels.
- Skills: the general ones are in `agents/skills*.ts` (search and overview, memory, web, channels). A channel type's skills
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

Planned: agents using MCP servers' tools, beside their skills. Remote servers (an address) from any host, local ones
(a program) only from a desktop host; one bot permission per server (`mcp:<name>`), its keys as `credential` settings
on the host's device, and what its tools return treated as data, like the web.

## Coding agents

The Coding agent bot (`plugins/builtin/agents/coder.ts`, decision 0046) lends its skills to a coding agent run in the
workspace's readable folder, such as Claude Code in the workspace console. While the bot runs on its host's desktop
app, the main process serves a local MCP server (`electron/connector.js`) and writes its address and the workspace's
token into the folder's `.mcp.json`; requests go to the page, which runs the skill as the bot (`agents/connector.ts`).
Skills that need the bot's own language model are left out. The folder's `AGENTS.md` tells the agent about it.

- The agent works for the host's member: skills get them as `SkillEnv.askerId` (in chat, the member who asked), so
  `tasks_assigned` lists theirs too. `workspace_info` (connector only) names the bot, that member and every channel.
- Skills list channels as `Category/name`, and `findChannel` takes that form when names repeat.
- `git_local_folder` gives a git channel's working copy on this computer, for the agent's own tools.
- Beyond the skills, the connector offers the plugin API itself (`agents/connectorApi.ts`): `api_plugins`,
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
- A device hosting several Coding agent bots in a workspace serves it with the one added first (lowest id); the
  others take over if it stops.

## Testing

`app/tests/agents/` runs the skills against the real in-app plugins with a stub `BotContext`. Against a real model, any
llama.cpp server with a small instruct model works (8k context, `--parallel 2`). Playtests in the running app:
`app/scripts/playtest/README.md`.
