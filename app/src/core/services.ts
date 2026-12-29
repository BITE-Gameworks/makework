// Outside services (social networks) for MakeWork's own plugins: requests and sign-in through the desktop app, a
// credential kept for an account, and the bot that works with it. The plugin's view gets `channelServices`, its bot
// `botServices` (plugins/types.ts).
import { mayUseCredential, type RowsOf } from "../p2p/credentialRules";
import type { Row } from "../p2p/permissions";
import type { BotServices, ChannelServices, ServiceInit, ServiceReply } from "../plugins/types";
import { isOwnBotType } from "../plugins/registry";
import { account } from "./account";
import { addBot } from "./addBot";
import { ensureContent, refHash, storedBlob } from "./content";
import { archiveCredential, credentialSecret, setCredentialAccess, storeCredential } from "./credentials";
import { desktop, desktopError } from "./desktop";
import { myId } from "./members";
import { can } from "./roles";
import { getToken, setToken } from "./secrets";
import { channelLabel, workspaces } from "./workspaces";
import { workspaceLedger } from "./serverless";
import { readJson, writeJson } from "./storage";

async function request(url: string, init?: ServiceInit): Promise<ServiceReply> {
  if (!desktop?.services) throw new Error("This needs the desktop app.");
  try {
    return await desktop.services.request(url, init);
  } catch (e) {
    throw desktopError(e);
  }
}

const rowsOf = (workspaceId: string): RowsOf => (plugin, table, where = {}) => (workspaceLedger(workspaceId)?.select(plugin, table, where) ?? []) as Row[];

function mayUse(workspaceId: string, credentialId: number, userId: number): boolean {
  const rows = rowsOf(workspaceId);
  const [credential] = rows("bots", "bots_credentials", { id: credentialId });
  return !!credential && !credential.archived_at && credential.owner_id != null && mayUseCredential(rows, credential, userId);
}

export function channelServices(workspaceId: string, botType: string): ChannelServices {
  const bridge = desktop?.services;
  return {
    mayUse: (credentialId, userId) => mayUse(workspaceId, credentialId, userId ?? myId(workspaceId) ?? -1),
    chats: () => (workspaces.byId[workspaceId]?.channels ?? []).filter((c) => c.type === "chat").map((c) => ({ id: c.id, name: channelLabel(workspaceId, c) })),
    ...(bridge && {
      connect: {
        redirect: bridge.redirect,
        allowed: () => can(workspaceId, "store_credentials"),
        request,
        signIn: async (url, state) => {
          try {
            return await bridge.signIn(url, state);
          } catch (e) {
            throw desktopError(e);
          }
        },
        bot: async () => {
          const me = myId(workspaceId);
          const found = rowsOf(workspaceId)("bots", "bots_bots", { type: botType }).find((row) => Number(row.host) === me && row.enabled !== false);
          if (found) return Number(found.user_id);
          if (!can(workspaceId, "manage_bots")) throw new Error("Connecting an account needs a bot that you run. Ask a member with Manage bots to add one.");
          return addBot(workspaceId, botType);
        },
        keep: async (name, secret, botId) => {
          const taken = new Set(rowsOf(workspaceId)("bots", "bots_credentials").map((row) => String(row.name)));
          let free = name.slice(0, 60);
          for (let n = 2; taken.has(free); n++) free = `${name.slice(0, 56)} ${n}`;
          const { id } = await storeCredential(workspaceId, free, secret);
          await setCredentialAccess(workspaceId, id, "bot", botId, "use");
          return id;
        },
        drop: async (credentialId) => void await archiveCredential(workspaceId, credentialId),
      },
    }),
  };
}

export function botServices(workspaceId: string, botUserId: number, botType: string, needs: (permission: string) => void): BotServices {
  const need = () => {
    needs("services");
    if (!isOwnBotType(botType)) throw new Error("Only MakeWork's own bots work with outside services.");
  };
  const keptName = (key: string) => `bot:${workspaceId}:${botUserId}:${key}`;
  return {
    available: () => !!desktop?.services,
    request: async (url, init) => {
      need();
      return request(url, init);
    },
    credential: async (id) => {
      need();
      const given = rowsOf(workspaceId)("bots", "bots_credential_access", { credential_id: id, subject: "bot", subject_id: botUserId }).length > 0;
      return given ? credentialSecret(workspaceId, id) : null;
    },
    mayUse: (credentialId, userId) => mayUse(workspaceId, credentialId, userId),
    file: async (url) => {
      need();
      const hash = refHash(url);
      if (!hash) return null;
      return (await storedBlob(hash).catch(() => null)) ?? (await ensureContent(workspaceId, hash) ? storedBlob(hash) : null);
    },
    session: {
      get: async (key) => {
        need();
        return getToken(keptName(key));
      },
      set: async (key, value) => {
        need();
        await setToken(keptName(key), value);
      },
    },
    notes: {
      get: (key) => readJson<string | null>(`mw.${account()?.id ?? "nobody"}.${keptName(key)}`, null),
      set: (key, value) => writeJson(`mw.${account()?.id ?? "nobody"}.${keptName(key)}`, value),
    },
  };
}
