// Workspace settings > Credentials: the workspace's secrets, who gets each and what happened to it. What a member may
// not do isn't offered; every member's policy refuses it anyway (p2p/credentialRules.ts).
import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { detailedMessage } from "../api/client";
import { account, isOwnPassword } from "../core/account";
import { backedUpCredentials, forgetBackup } from "../core/credentialBackup";
import {
  archiveCredential, credentialList, eraseCredential, giveCredential, replaceCredential, restoreCredential, setCredentialAccess,
  storeCredential, undoReplace, viewCredential, type CredentialAccess, type CredentialInfo,
} from "../core/credentials";
import { member, memberList, myId } from "../core/members";
import { nodeList } from "../core/nodes";
import { showToast } from "../core/notices";
import { can, roleList } from "../core/roles";
import { relativeTime } from "../core/time";
import { workspaceApi } from "../core/workspaces";
import type { CredentialEvent, CredentialRight, CredentialSubject } from "../p2p/credentialRules";
import { Icon } from "../theme/icons";
import Collapse from "../ui/Collapse";
import ConfirmPrompt from "../ui/ConfirmPrompt";
import Dialog from "../ui/Dialog";
import Disclosure from "../ui/Disclosure";
import MemberSearch from "../ui/MemberSearch";
import Notice from "../ui/Notice";
import Select from "../ui/Select";
import { createCopied } from "../ui/clipboard";
import { focusWhenShown } from "../ui/focus";

const shownForMs = 60_000;
const historyShown = 20;
const eventText: Record<CredentialEvent, string> = {
  added: "added it", viewed: "viewed the secret", replaced: "replaced the secret", archived: "archived it", restored: "restored it",
  shared: "gave access", unshared: "took access away",
};
const notBackedUp = "Saved, but not in your own backup: your account's server can't be reached or has no room. Keep a copy yourself.";

export default function Credentials(props: { workspaceId: string }) {
  const [list, setList] = createSignal<CredentialInfo[]>([]);
  const [open, setOpen] = createSignal<number | null>(null);
  const [name, setName] = createSignal("");
  const [secret, setSecret] = createSignal("");
  const [error, setError] = createSignal("");
  const [viewing, setViewing] = createSignal<CredentialInfo | null>(null);
  const refresh = () => setList(credentialList(props.workspaceId));
  refresh();
  onCleanup(workspaceApi(props.workspaceId).plugin("bots").onEvent(refresh));
  const run = async (action: () => Promise<unknown>) => {
    setError("");
    try { await action(); } catch (e) { setError(detailedMessage(e)); }
    refresh();
  };
  const add = () => run(async () => {
    const { id, backedUp } = await storeCredential(props.workspaceId, name().trim(), secret());
    setName("");
    setSecret("");
    setOpen(id);
    if (!backedUp) setError(notBackedUp);
  });
  // By id, so a row keeps its fields while the list is read again.
  const ids = (archived: boolean) => list().filter((c) => c.archived === archived).map((c) => c.id);
  const row = (id: number) => (
    <Show when={list().find((c) => c.id === id)}>{(credential) =>
      <CredentialRow workspaceId={props.workspaceId} credential={credential()} open={open() === id} run={run} report={setError}
        onToggle={() => setOpen(open() === id ? null : id)} onView={() => setViewing(credential())} />
    }</Show>
  );
  return (
    <section class="settings-section credentials">
      <h2>Credentials</h2>
      <p class="hint">Secrets for bots and plugins, such as a model server's key or a dashboard feed's token, used by name.
        Whoever adds one chooses who gets it.</p>
      <Notice message={error()} onDismiss={() => setError("")} />
      <For each={ids(false)}>{row}</For>
      <Show when={can(props.workspaceId, "store_credentials")} fallback={<p class="hint">Your role can't add credentials.</p>}>
        <form class="bot-credential" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <input class="mw-input mw-box" placeholder="Name" aria-label="Name" maxLength={64} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
          <input class="mw-input mw-box" type="password" placeholder="Secret" aria-label="Secret" autocomplete="off" value={secret()} onInput={(e) => setSecret(e.currentTarget.value)} />
          <button class="mw-button mw-box" type="submit" disabled={!name().trim() || !secret()}>Save credential</button>
        </form>
      </Show>
      <Show when={ids(true).length}>
        <h3>Archived</h3>
        <p class="hint">These don't work until they are restored.</p>
        <For each={ids(true)}>{row}</For>
      </Show>
      <CredentialBackups workspaceId={props.workspaceId} />
      <ViewDialog workspaceId={props.workspaceId} credential={viewing()} onClose={() => { setViewing(null); refresh(); }} />
    </section>
  );
}

function CredentialRow(props: {
  workspaceId: string; credential: CredentialInfo; open: boolean; onToggle: () => void; onView: () => void;
  run: (action: () => Promise<unknown>) => Promise<void>; report: (message: string) => void;
}) {
  const [replacing, setReplacing] = createSignal(false);
  const [secret, setSecret] = createSignal("");
  const [asking, setAsking] = createSignal<"archive" | "erase" | null>(null);
  const c = () => props.credential;
  const nameOf = (userId: number) => nodeList(props.workspaceId).find((n) => n.userId === userId)?.name ?? member(props.workspaceId, userId).displayName;
  const names = (ids: number[]) => ids.map(nameOf).join(", ");
  const replace = () => props.run(async () => {
    const { backedUp } = await replaceCredential(props.workspaceId, c().id, secret());
    setReplacing(false);
    setSecret("");
    if (!backedUp) props.report(notBackedUp);
  });
  return (
    <div class="credential-item">
      <div class="bot-credential">
        <Disclosure class="credential-name" open={props.open} onToggle={props.onToggle}>{c().name}</Disclosure>
        <Show when={c().canManage && c().waiting.length && !c().archived}><span class="hint">{c().waiting.length} waiting</span></Show>
        <Show when={c().canManage && c().former.length}><span class="warning">Replace it</span></Show>
        <Show when={c().canView && c().held}><button class="mw-button mw-box" onClick={() => props.onView()}>View</button></Show>
        <Show when={c().canManage && !c().archived}>
          <button class="mw-button mw-box" aria-expanded={replacing()} onClick={() => { setSecret(""); setReplacing(!replacing()); }}>Replace</button>
        </Show>
        <Show when={c().canArchive}>
          <Show when={c().archived} fallback={<button class="mw-button mw-box" onClick={() => setAsking("archive")}>Archive</button>}>
            <button class="mw-button mw-box" onClick={() => void props.run(() => restoreCredential(props.workspaceId, c().id))}>Restore</button>
          </Show>
        </Show>
        <Show when={c().canErase}><button class="mw-button mw-box" onClick={() => setAsking("erase")}>Erase</button></Show>
      </div>
      <Collapse open={replacing()}>
        <form class="bot-credential" onSubmit={(e) => { e.preventDefault(); void replace(); }}>
          <input class="mw-input mw-box" type="password" placeholder="New secret" aria-label="New secret" autocomplete="off" value={secret()} onInput={(e) => setSecret(e.currentTarget.value)} />
          <button class="mw-button mw-box" type="submit" disabled={!secret()}>Save</button>
          <Show when={c().previousHeld}>
            <button class="mw-button mw-box" type="button" onClick={() => void props.run(async () => {
              const { backedUp } = await undoReplace(props.workspaceId, c().id);
              setReplacing(false);
              if (!backedUp) props.report(notBackedUp);
            })}>Use the earlier one</button>
          </Show>
        </form>
      </Collapse>
      <Collapse open={props.open}>
        <div class="credential-details">
          <Show when={c().ownerId !== null} fallback={
            <p class="hint">Added before credentials had owners. It can be managed once {nameOf(c().addedBy)} opens this version of the app.</p>
          }>
            <p class="hint">Belongs to {nameOf(c().ownerId!)}.</p>
          </Show>
          <Show when={c().former.length && c().canManage}>
            <p class="warning">{names(c().former)} had this secret and may still know it. Change it where it is used, then replace it here.</p>
          </Show>
          <Show when={c().waiting.length && c().canManage && !c().archived}>
            <div class="bot-credential">
              <span>Waiting for the secret: {names(c().waiting)}</span>
              <button class="mw-button mw-box" disabled={!c().held} onClick={() => void props.run(async () => {
                const missing = await giveCredential(props.workspaceId, c().id, c().waiting);
                if (missing.length) props.report(`${names(missing)} can't get it yet: they have to open the workspace once.`);
              })}>Give it to them</button>
            </div>
          </Show>
          <Access {...props} nameOf={nameOf} />
          <Show when={c().history.length}>
            <h4>History</h4>
            <ul class="credential-history">
              <For each={c().history.slice(0, historyShown)}>{(e) =>
                <li><span>{nameOf(e.userId)} {eventText[e.kind]}</span><span class="hint">{relativeTime(e.at)}</span></li>
              }</For>
            </ul>
          </Show>
        </div>
      </Collapse>
      <ConfirmPrompt open={asking() !== null} confirmLabel={asking() === "erase" ? "Erase" : "Archive"} word={asking() === "erase" ? c().name : undefined}
        question={asking() === "erase" ? `Erase '${c().name}' for good? Nobody can restore it here.` : `Archive '${c().name}'? Bots and plugins using it can't sign in until it is restored.`}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          const action = asking() === "erase" ? eraseCredential : archiveCredential;
          setAsking(null);
          void props.run(() => action(props.workspaceId, c().id));
        }} />
    </div>
  );
}

function Access(props: {
  workspaceId: string; credential: CredentialInfo; nameOf: (userId: number) => string;
  run: (action: () => Promise<unknown>) => Promise<void>; report: (message: string) => void;
}) {
  const c = () => props.credential;
  const owner = () => c().ownerId === myId(props.workspaceId);
  const roles = () => roleList(props.workspaceId).filter((r) => !r.everyone && !r.guest);
  const label = (a: CredentialAccess) => a.subject === "role"
    ? `Role: ${String(roleList(props.workspaceId).find((r) => r.id === a.subjectId)?.name ?? "removed")}` : props.nameOf(a.subjectId);
  const set = (subject: CredentialSubject, id: number, right: CredentialRight | null) => props.run(async () => {
    const missing = await setCredentialAccess(props.workspaceId, c().id, subject, id, right);
    if (missing.length) props.report(`${missing.map(props.nameOf).join(", ")} can't get the secret yet: they have to open the workspace once.`);
  });
  const free = (subject: CredentialSubject, id: number) => !c().access.some((a) => a.subject === subject && a.subjectId === id);
  const people = () => memberList(props.workspaceId).filter((m) => !m.bot && m.id !== c().ownerId && free("member", m.id));
  const others = () => [
    ...roles().filter((r) => free("role", r.id)).map((r) => ({ value: `role:${r.id}`, label: `Role: ${String(r.name)}` })),
    ...memberList(props.workspaceId).filter((m) => m.bot && free("bot", m.id)).map((m) => ({ value: `bot:${m.id}`, label: `Bot: ${m.displayName}` })),
    ...nodeList(props.workspaceId).filter((n) => n.status === "authorized" && free("node", n.userId)).map((n) => ({ value: `node:${n.userId}`, label: `Node: ${n.name}` })),
  ];
  const changeable = (a: CredentialAccess) => c().canManage && (a.can !== "manage" || owner());
  return (
    <Show when={c().ownerId !== null}>
      <h4>Who gets it</h4>
      <For each={c().access} fallback={<p class="hint">Only {props.nameOf(c().ownerId!)}.</p>}>{(a) =>
        <div class="bot-credential">
          <span>{label(a)}</span>
          <Show when={(a.subject === "member" || a.subject === "role") && changeable(a)} fallback={<span class="hint credential-right">{{ use: "Can use", view: "Can view", manage: "Can manage" }[a.can]}</span>}>
            <Select<CredentialRight> label={`Access of ${label(a)}`} value={a.can} options={[{ value: "use", label: "Can use" }, { value: "view", label: "Can view" },
              ...(a.subject === "member" && owner() ? [{ value: "manage" as const, label: "Can manage" }] : [])]}
              onChange={(right) => void set(a.subject, a.subjectId, right)} />
          </Show>
          <Show when={changeable(a)}>
            <button class="icon-button" title="Take access away" aria-label={`Take access away from ${label(a)}`} onClick={() => void set(a.subject, a.subjectId, null)}><Icon name="close" size={14} /></button>
          </Show>
        </div>
      }</For>
      <Show when={c().canManage}>
        <div class="bot-credential">
          <MemberSearch members={people()} label="Give a member access" placeholder="Give a member access" onPick={(id) => void set("member", id, "use")} />
          <Show when={others().length}>
            <Select label="Give a role, bot or node access" value="" options={[{ value: "", label: "Role, bot or node" }, ...others()]} onChange={(value) => {
              const [subject, id] = value.split(":");
              if (id) void set(subject as CredentialSubject, Number(id), "use");
            }} />
          </Show>
        </div>
        <p class="hint">Can use: post and act through it (such as a social account) without getting the secret. A bot's secret goes to the member who runs it. New members of a role, and a bot's new host, wait until you give it to them.</p>
      </Show>
    </Show>
  );
}

// Asks for the password first, for accounts that have one, and hides the secret again after a minute.
function ViewDialog(props: { workspaceId: string; credential: CredentialInfo | null; onClose: () => void }) {
  const [password, setPassword] = createSignal("");
  const [secret, setSecret] = createSignal<string | null>(null);
  const [error, setError] = createSignal("");
  const { copied, copy } = createCopied();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    clearTimeout(timer);
    setPassword("");
    setSecret(null);
    setError("");
    props.onClose();
  };
  onCleanup(() => clearTimeout(timer));
  const show = async () => {
    const credential = props.credential;
    if (!credential) return;
    setError("");
    try {
      if (account()?.hasPassword && !(await isOwnPassword(password()))) return void setError("Wrong password.");
      const text = await viewCredential(props.workspaceId, credential.id);
      if (props.credential?.id !== credential.id) return;
      setPassword("");
      setSecret(text);
      timer = setTimeout(close, shownForMs);
    } catch (e) {
      setError(detailedMessage(e));
    }
  };
  return (
    <Dialog open={props.credential !== null} title={props.credential?.name ?? "Credential"} onClose={close}>
      <Show when={secret() !== null} fallback={
        <form class="account-stack" onSubmit={(e) => { e.preventDefault(); void show(); }}>
          <p class="hint">Its history notes that you viewed it.</p>
          <Show when={account()?.hasPassword}>
            <input ref={focusWhenShown} class="mw-input mw-box" type="password" autocomplete="current-password" placeholder="Your account's password" aria-label="Your account's password"
              value={password()} onInput={(e) => setPassword(e.currentTarget.value)} />
          </Show>
          <button class="mw-button primary mw-box" type="submit" disabled={account()?.hasPassword && !password()}>Show the secret</button>
        </form>
      }>
        <div class="account-stack mw-fade-in">
          <code class="credential-secret">{secret()}</code>
          <button class="mw-button mw-box" onClick={() => void copy(secret()!)}>{copied() ? "Copied" : "Copy"}</button>
          <p class="hint">Hidden again after a minute.</p>
        </div>
      </Show>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </Dialog>
  );
}

// The member's own copies (core/credentialBackup.ts): of one workspace, only those missing there; without one, all.
export function CredentialBackups(props: { workspaceId?: string }) {
  const [backups, { refetch }] = createResource(() => backedUpCredentials().catch(() => []));
  const [forgetting, setForgetting] = createSignal<{ workspaceId: string; name: string } | null>(null);
  const shown = () => {
    const all = backups() ?? [];
    if (!props.workspaceId) return all;
    const here = new Set(credentialList(props.workspaceId).map((c) => c.name));
    return all.filter((b) => b.workspaceId === props.workspaceId && !here.has(b.name));
  };
  const { copy } = createCopied();
  const [error, setError] = createSignal("");
  const [password, setPassword] = createSignal("");
  const copySecret = async (secret: string) => {
    setError("");
    if (account()?.hasPassword && !(await isOwnPassword(password()))) return void setError("Enter your account's password to copy a secret.");
    if (await copy(secret)) showToast("Secret copied.");
  };
  return (
    <Show when={shown().length}>
      <div class="credentials mw-fade-in">
        <h3>{props.workspaceId ? "In your backup, not in this workspace" : "Backed up credentials"}</h3>
        <p class="hint">Your own encrypted copies of secrets you added to workspaces. Only you can read them.</p>
        <Show when={account()?.hasPassword}>
          <input class="mw-input mw-box credential-password" type="password" autocomplete="current-password" placeholder="Your account's password, to copy" aria-label="Your account's password"
            value={password()} onInput={(e) => setPassword(e.currentTarget.value)} />
        </Show>
        <For each={shown()}>{(b) =>
          <div class="bot-credential">
            <span>{b.name}<Show when={!props.workspaceId && b.workspaceName}><span class="hint"> {b.workspaceName}</span></Show></span>
            <button class="mw-button mw-box" onClick={() => void copySecret(b.secret)}>Copy secret</button>
            <button class="mw-button mw-box" onClick={() => setForgetting(b)}>Forget</button>
          </div>
        }</For>
        <Show when={error()}><p class="warning">{error()}</p></Show>
        <ConfirmPrompt open={forgetting() !== null} question={`Forget your copy of '${forgetting()?.name ?? ""}'?`} confirmLabel="Forget" onCancel={() => setForgetting(null)}
          onConfirm={() => {
            const b = forgetting();
            setForgetting(null);
            if (b) void forgetBackup(b.workspaceId, b.name).then(refetch, (e) => setError(detailedMessage(e)));
          }} />
      </div>
    </Show>
  );
}
