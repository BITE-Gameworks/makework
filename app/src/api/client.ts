import { devBuild } from "../core/devBuild";
import type { Transport } from "./transport";
import type {
  ApiErrorCode,
  ApiRequest,
  ApiResponse,
  ApiValue,
  PluginInfo,
  Row,
  ServerEvent,
} from "./types";

export class ApiRequestError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly requestId: string | null,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

// Text for users, by error code. error.message is for developers only, except policy refusals (below).
const userMessages: Record<ApiErrorCode, string> = {
  invalid_request: "That request was not valid.",
  unknown_plugin: "This workspace doesn't have that feature.",
  no_handler: "This workspace doesn't support that action.",
  access_denied: "You don't have access to that.",
  failed: "The workspace couldn't do that.",
  internal_error: "Something went wrong in the workspace.",
};

// An error raised on this device whose message is written for the user (a file that can't be read, ...).
export class ShownError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ShownError";
  }
}

// Also by name: a plugin's package has its own copy of these classes (vite.packages.ts), and the app's errors reach it.
export const isShown = (error: unknown): error is ShownError => error instanceof ShownError || (error as Error | null)?.name === "ShownError";
const isRefusal = (error: unknown): error is ApiRequestError => error instanceof ApiRequestError || (error as Error | null)?.name === "ApiRequestError";

export function userMessage(error: unknown): string {
  if (isShown(error)) return error.message;
  // Serverless policy refusals (p2p/policy.ts) are written for users.
  if (isRefusal(error)) {
    const shown = error.code === "access_denied" && error.message ? error.message : userMessages[error.code];
    return devBuild && error.message && error.message !== shown ? `${shown} (${error.code}: ${error.message})` : shown;
  }
  // A development run shows what went wrong, to fix it.
  if (devBuild) return error instanceof Error ? `${error.name}: ${error.message}` : `Error: ${String(error)}`;
  return "That didn't work. Try again.";
}

// For actions that run on this device as well: what went wrong there says more than the fallback above.
export function detailedMessage(error: unknown): string {
  const known = isShown(error) || isRefusal(error);
  return !known && error instanceof Error && error.message ? error.message : userMessage(error);
}

type Args = Record<string, ApiValue>;

// A bot working for a member sees only the channels that member sees: requests naming another channel are refused,
// and rows of other channels are left out of answers.
export type ChannelScreen = (channelId: number) => boolean;

const hiddenChannelError = "The member who asked can't see that channel.";
const outsideLimitError = "This bot is limited to other categories.";

// Who a bot's client works for (`id`), and what it may reach. Without an id it only narrows the bot's own view.
export interface BotScope { id?: number; visible: ChannelScreen; category?: (categoryId: number) => boolean }

function named(request: Omit<ApiRequest, "requestId">, column: "channel_id" | "category_id"): number[] {
  return [request.args, request.where, request.values].flatMap((part) => (part && part[column] != null ? [Number(part[column])] : []));
}

function screened(data: unknown, visible: ChannelScreen): unknown {
  const keep = (row: unknown) => !(row && typeof row === "object" && "channel_id" in row && (row as { channel_id: unknown }).channel_id != null
    && !visible(Number((row as { channel_id: unknown }).channel_id)));
  if (Array.isArray(data)) return data.filter(keep).map((row) => screened(row, visible));
  if (data && typeof data === "object")
    return Object.fromEntries(Object.entries(data).map(([key, value]) =>
      [key, Array.isArray(value) ? screened(value, visible) : value && typeof value === "object" && !keep(value) ? null : value]));
  return data;
}

// The typed client for one workspace connection.
export class ApiClient {
  private nextRequestId = 1;
  private describeCache?: { answer: Promise<PluginInfo[]>; stop: () => void };

  constructor(private readonly transport: Transport, private readonly actingAs?: number,
    private readonly scope?: BotScope) {}

  // The same connection, with every request made as a bot the signed-in member hosts. With a member in `scope`, for
  // that member: its changes must pass the workspace's rules as theirs too, and it sees only their channels.
  forBot(botUserId: number, scope?: BotScope): ApiClient {
    return new ApiClient(this.transport, botUserId, scope);
  }

  async request<T>(request: Omit<ApiRequest, "requestId">): Promise<T> {
    const screen = this.scope?.visible;
    if (screen && named(request, "channel_id").some((id) => !screen(id)))
      throw new ApiRequestError("access_denied", this.scope?.id === undefined ? outsideLimitError : hiddenChannelError, null);
    const category = this.scope?.category;
    if (category && named(request, "category_id").some((id) => !category(id))) throw new ApiRequestError("access_denied", outsideLimitError, null);
    const requestId = String(this.nextRequestId++);
    const raw = await this.transport.send(JSON.stringify({
      requestId, ...(this.actingAs ? { as: this.actingAs } : {}), ...(this.actingAs && this.scope?.id !== undefined ? { for: this.scope.id } : {}), ...request,
    }));
    const response = JSON.parse(raw) as ApiResponse<T>;
    if (!response.ok)
      throw new ApiRequestError(response.error.code, response.error.message, response.requestId);
    return screen ? screened(response.data, screen) as T : response.data;
  }

  // Channel and workspace plugin changes both come from the channels plugin.
  describe(refresh = false): Promise<PluginInfo[]> {
    if (refresh || !this.describeCache) {
      this.describeCache?.stop();
      const answer = this.request<{ plugins: PluginInfo[] }>({ action: "describe" }).then((data) => data.plugins);
      const clear = () => {
        if (this.describeCache?.answer !== answer) return;
        this.describeCache.stop();
        this.describeCache = undefined;
      };
      this.describeCache = { answer, stop: this.plugin("channels").onEvent(clear) };
      answer.catch(clear);
    }
    return this.describeCache.answer;
  }

  // `active` tells the client whether the view it serves is currently shown: a hidden kept view's live stores
  // stay quiet (plugins/live.ts), so a client handed to a channel view is made with the host's accessor.
  plugin(name: string, active?: () => boolean): PluginClient {
    return new PluginClient(this, name, active);
  }

  onEvent(handler: (event: ServerEvent) => void): () => void {
    return this.transport.subscribe(handler);
  }

  close(): void {
    this.transport.close();
  }
}

// A client pinned to one plugin, the only API a channel UI or plugin gets.
export class PluginClient {
  constructor(
    private readonly api: ApiClient,
    readonly name: string,
    // Whether the view this client serves is shown; absent means yes (everything outside a channel view).
    readonly active?: () => boolean,
  ) {}

  call<T>(action: string, args?: Args): Promise<T> {
    return this.api.request<T>({ plugin: this.name, action, args });
  }

  async read(table: string, where?: Args): Promise<Row[]> {
    const data = await this.api.request<{ rows: Row[] }>({ plugin: this.name, action: "read", table, where });
    return data.rows;
  }

  async insert(table: string, values: Args): Promise<number> {
    const data = await this.api.request<{ id: number }>({ plugin: this.name, action: "insert", table, values });
    return data.id;
  }

  async update(table: string, values: Args, where: Args): Promise<number> {
    const data = await this.api.request<{ updated: number }>({
      plugin: this.name, action: "update", table, values, where,
    });
    return data.updated;
  }

  async delete(table: string, where: Args): Promise<number> {
    const data = await this.api.request<{ deleted: number }>({ plugin: this.name, action: "delete", table, where });
    return data.deleted;
  }

  async describe(): Promise<PluginInfo | undefined> {
    return (await this.api.describe()).find((e) => e.name === this.name);
  }

  onEvent(handler: (event: ServerEvent) => void): () => void {
    return this.api.onEvent((event) => {
      if (event.plugin === this.name) handler(event);
    });
  }
}
