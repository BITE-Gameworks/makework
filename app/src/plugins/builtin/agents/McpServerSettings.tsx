// The workspace's MCP servers (docs/agents.md, MCP servers), in the agents plugin's part of Workspace settings > Plugins.
import { For, Show, createResource, createSignal } from "solid-js";
import { cleanServerName, listMcpTools, mcpServersKey, workspaceMcpServers, type McpServer } from "../../../agents/mcp";
import { userMessage } from "../../../api/client";
import { credentials } from "../../../core/credentials";
import { can } from "../../../core/roles";
import { workspaceApi } from "../../../core/workspaces";
import Collapse from "../../../ui/Collapse";
import Select from "../../../ui/Select";
import "./McpServerSettings.css";

type Kind = "url" | "command";

export default function McpServerSettings(props: { workspaceId: string; onError: (text: string) => void }) {
  const bots = () => workspaceApi(props.workspaceId).plugin("bots");
  const [servers, { mutate, refetch }] = createResource(() => props.workspaceId, () => workspaceMcpServers(bots()));
  const [keys] = createResource(() => props.workspaceId, credentials);
  const [checked, setChecked] = createSignal<Record<string, string>>({});
  const allowed = () => can(props.workspaceId, "manage_bots");
  const keyOptions = () => [{ value: 0, label: "No key" }, ...(keys() ?? []).map((row) => ({ value: Number(row.id), label: String(row.name) }))];

  const save = async (list: McpServer[]) => {
    props.onError("");
    try {
      mutate(list);
      await bots().call("set-default", { key: mcpServersKey, value: list.length ? JSON.stringify(list) : "" });
    } catch (e) {
      props.onError(userMessage(e));
    }
    await refetch();
  };
  const change = (at: number, patch: Partial<McpServer>) => {
    const list = [...(servers() ?? [])];
    const next = { ...list[at], ...patch };
    if (!next.url) delete next.url;
    if (!next.command) delete next.command;
    if (!next.credential) delete next.credential;
    if (!next.command || !next.keyEnv) delete next.keyEnv;
    list[at] = next;
    void save(list);
  };
  const add = () => {
    const taken = new Set((servers() ?? []).map((s) => s.name));
    let n = 1;
    while (taken.has(`server-${n}`)) n++;
    void save([...(servers() ?? []), { name: `server-${n}`, url: "https://" }]);
  };
  const check = async (server: McpServer) => {
    setChecked((c) => ({ ...c, [server.name]: "Asking..." }));
    const text = await listMcpTools(props.workspaceId, server).then(
      (tools) => (tools.length ? `${tools.length} ${tools.length === 1 ? "tool" : "tools"}: ${tools.map((t) => t.name).join(", ")}` : "It offers no tools."),
      (e) => userMessage(e));
    setChecked((c) => ({ ...c, [server.name]: text }));
  };

  return (
    <div class="mcp-servers">
      <strong>MCP servers</strong>
      <p class="hint">
        Agents use their tools with the permission for each server (on the bot's card). An address works from any host;
        a program runs only on a desktop host, after that computer's user approved it. A key is a credential from
        Workspace settings {">"} Bots, sent as a bearer token or, to a program, in the environment variable named.
      </p>
      <For each={servers() ?? []}>{(server, at) => {
        const kind = (): Kind => (server.command !== undefined ? "command" : "url");
        return (
          <div class="mcp-server mw-box">
            <label class="account-field">
              <span>Name <span class="hint">(its permission is mcp:{server.name})</span></span>
              <input class="mw-input mw-box" disabled={!allowed()} value={server.name}
                onChange={(e) => {
                  const name = cleanServerName(e.currentTarget.value);
                  if (name && !(servers() ?? []).some((s, i) => i !== at() && s.name === name)) change(at(), { name });
                  else e.currentTarget.value = server.name;
                }} />
            </label>
            <label class="account-field">
              <span>Kind</span>
              <Select<Kind> label="Kind of MCP server" disabled={!allowed()} value={kind()}
                options={[{ value: "url", label: "Address (remote)" }, { value: "command", label: "Program (desktop host)" }]}
                onChange={(value) => change(at(), value === "url" ? { url: "https://", command: undefined } : { command: "npx -y ", url: undefined })} />
            </label>
            <label class="account-field">
              <span>{kind() === "url" ? "Address" : "Command line"}</span>
              <input class="mw-input mw-box" disabled={!allowed()} value={(kind() === "url" ? server.url : server.command) ?? ""}
                placeholder={kind() === "url" ? "https://example.com/mcp" : "npx -y @modelcontextprotocol/server-filesystem /path"}
                onChange={(e) => change(at(), kind() === "url" ? { url: e.currentTarget.value.trim() } : { command: e.currentTarget.value.trim() })} />
            </label>
            <label class="account-field">
              <span>Key</span>
              <Select<number> label="MCP server key" disabled={!allowed()} value={server.credential ?? 0} options={keyOptions()}
                onChange={(value) => change(at(), { credential: value || undefined })} />
            </label>
            <Show when={kind() === "command" && server.credential}>
              <label class="account-field">
                <span>Environment variable for the key</span>
                <input class="mw-input mw-box" disabled={!allowed()} value={server.keyEnv ?? ""} placeholder="API_KEY"
                  onChange={(e) => change(at(), { keyEnv: e.currentTarget.value.trim() })} />
              </label>
            </Show>
            <div class="mcp-server-actions">
              <button class="mw-button mw-box" onClick={() => void check(server)}>List its tools here</button>
              <button class="mw-button mw-box" disabled={!allowed()} onClick={() => void save((servers() ?? []).filter((_, i) => i !== at()))}>Remove</button>
            </div>
            <Collapse open={!!checked()[server.name]}><p class="hint mw-fade-in">{checked()[server.name]}</p></Collapse>
          </div>
        );
      }}</For>
      <div>
        <button class="mw-button mw-box" disabled={!allowed()} onClick={add}>Add an MCP server</button>
      </div>
    </div>
  );
}
