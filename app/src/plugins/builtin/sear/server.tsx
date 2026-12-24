// SearXNG on this computer (SearchServer in types.ts), in the desktop app: offered in the channel when nothing else can
// search, and turned on and off in the plugin's settings.
import { Show, createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { render } from "solid-js/web";
import { userMessage } from "../../../api/client";
import type { SafeSearch } from "../../../core/searxng";
import Collapse from "../../../ui/Collapse";
import ContainerProblem from "../../../ui/ContainerProblem";
import Select from "../../../ui/Select";
import { Switch } from "../../../ui/Switch";
import { ProgressBar } from "../../../ui/UploadList";
import type { ChannelContext, PluginSetting, SearchServer, SearchServerState, SettingContext } from "../../types";
import { safeSearchOf } from "./provider";

const safeChoices: { value: SafeSearch; label: string }[] = [
  { value: 0, label: "Off" },
  { value: 1, label: "Moderate" },
  { value: 2, label: "Strict" },
];

const mb = (bytes: number) => `${Math.round(bytes / 1024 ** 2)} MB`;
const size = "about 100 MB, 290 MB on disk";
const lookMs = 5000;

export function createServerState(server: SearchServer | undefined): Accessor<SearchServerState | null> {
  const [state, setState] = createSignal<SearchServerState | null>(null);
  if (server) onCleanup(server.watch(setState));
  return state;
}

// Whether anything here can search, for the channel's view. It is looked at when the view shows, when the server changes, and
// now and then while nothing can, since an AI Node that begins to search doesn't say so. `onReady`: something can, after
// nothing could.
export function createReadiness(context: ChannelContext, onReady: () => void) {
  const search = context.search!;
  const server = search.server;
  const state = createServerState(server);
  // Until it is known, it is as if something could.
  const [ready, setReady] = createSignal(true);
  const turnedOn = createMemo(() => state()?.on ?? false);
  const phase = createMemo(() => state()?.state);
  let looks = 0;
  const look = async () => {
    const mine = ++looks;
    const now = await search.ready!().catch(() => true);
    if (mine !== looks) return now;
    const before = ready();
    setReady(now);
    if (now && !before) onReady();
    return now;
  };
  // It is up by the time something is searched for.
  createEffect(() => {
    if (context.active() && turnedOn()) void server!.start().catch(() => {});
  });
  createEffect(on([() => context.active(), turnedOn, phase], ([shows]) => {
    if (shows) void look();
  }));
  const timer = setInterval(() => {
    if (context.active() && !ready()) void look();
  }, lookMs);
  onCleanup(() => {
    clearInterval(timer);
    looks++;
  });
  return { server, state, ready, look };
}

function stateText({ state, version }: SearchServerState): string {
  if (state === "ready") return `SearXNG ${version ?? ""}, running`;
  return state === "resting" ? "Starts with your next search." : "Starting SearXNG";
}

function ServerStatus(props: { state: SearchServerState; onAgain: () => void }) {
  const download = () => (props.state.progress?.error ? null : props.state.progress);
  return (
    <>
      <Show when={download()} fallback={<Show when={props.state.state !== "failed"}><p>{stateText(props.state)}</p></Show>}>
        {(at) => (
          <div class="web-search-download">
            <span>Downloading SearXNG</span>
            <span class="hint">{at().total ? `${mb(at().done)} of ${mb(at().total!)}` : ""}</span>
            <ProgressBar label="Downloading SearXNG" value={at().total ? Math.min(1, at().done / at().total!) : 0} />
          </div>
        )}
      </Show>
      <Show when={props.state.progress?.error}>{(error) => <p class="warning">The update failed: {error()}</p>}</Show>
      <ContainerProblem problem={props.state.error} get={props.state.get} command={props.state.command}>
        <Show when={props.state.state === "failed"}><button class="mw-button mw-box" onClick={() => props.onAgain()}>Try again</button></Show>
        <Show when={props.state.get.length}><span class="hint">It goes on by itself once one runs.</span></Show>
      </ContainerProblem>
    </>
  );
}

// Something done with the server, one at a time, and why it didn't work.
function createAct() {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, act };
}

// In the channel, while nothing here can search. `server` missing: the web and phone apps. `onRun`: the person wants what
// they typed searched for once it runs.
export function ServerOffer(props: { server: SearchServer | undefined; state: SearchServerState | null; onRun: () => void }) {
  const { busy, error, act } = createAct();
  return (
    <section class="web-search-offer mw-box mw-fade-in">
      <Show when={props.server} fallback={
        <>
          <h3>Nothing here searches yet</h3>
          <p>Sear searches through SearXNG, which the web and phone apps can't run. Turn on Web search on an AI Node (Settings &gt; AI), or
            open this channel in the desktop app, which can run it on your computer.</p>
        </>
      }>
        {(server) => (
          <Show when={props.state?.on} fallback={
            <>
              <h3>Nothing here searches yet</h3>
              <p>Sear can run its own search server, SearXNG, on this computer: no account, searches aren't kept, and only this computer reaches it.</p>
              <div class="web-search-row">
                <button class="mw-button mw-box primary" disabled={busy() || !props.state} onClick={() => {
                  props.onRun();
                  void act(() => server().setOn(true));
                }}>Run Sear on this computer</button>
                <span class="hint">{props.state?.kept ? "" : `Downloads ${size}.`}</span>
              </div>
              <p class="hint">Or turn on Web search on an AI Node (Settings &gt; AI).</p>
            </>
          }>
            <h3>Sear on this computer</h3>
            <ServerStatus state={props.state!} onAgain={() => void act(server().again)} />
          </Show>
        )}
      </Show>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </section>
  );
}

// In Settings > Plugins.
export const serverSetting: PluginSetting = {
  key: "server", type: "custom", label: "On this computer", desktop: true,
  mount: (element, context) => {
    const server = context.searchServer;
    if (server) return render(() => <ServerSettings server={server} context={context} />, element);
  },
};

function ServerSettings(props: { server: SearchServer; context: SettingContext }) {
  const { server, context } = props;
  const state = createServerState(server);
  const { busy, error, act } = createAct();
  const removal = createAct();
  return (
    <div class="web-search-settings">
      <Switch label="Run Sear on this computer" checked={state()?.on ?? false} disabled={busy() || removal.busy() || !state()} onChange={(on) => void act(() => server.setOn(on))} />
      <p class="hint">
        SearXNG in a locked-down container: no account, searches aren't kept, and only this computer reaches it. It starts when you search
        and stops after 15 minutes without.{state()?.kept ?? true ? "" : ` The download is ${size}.`}
      </p>
      <Show when={state()?.aiNode}><p class="hint">This computer's AI Node searches the web already, so you don't need both.</p></Show>
      <Collapse open={state()?.on ?? false}>
        <div class="web-search-settings">
          <Show when={state()}>{(now) => <ServerStatus state={now()} onAgain={() => void act(server.again)} />}</Show>
          <div class="web-search-row">
            <span>Safe search</span>
            <Select label="How much adult content is left out" value={safeSearchOf(context.setting)} options={safeChoices} onChange={(value) => context.set("safe", value)} />
            <button class="mw-button mw-box" disabled={busy() || !state()?.kept || (!!state()?.progress && !state()!.progress!.error)}
              title="Get the newest SearXNG: search sites change often" onClick={() => void act(server.update)}>Update</button>
          </div>
        </div>
      </Collapse>
      <Collapse open={!!state() && !state()!.on && state()!.kept}>
        <button class="mw-button mw-box" disabled={busy() || removal.busy()} onClick={() => void removal.act(server.remove)}>{removal.busy() ? "Deleting..." : "Delete the download"}</button>
      </Collapse>
      <Show when={error() || removal.error()}>{(problem) => <p class="warning">{problem()}</p>}</Show>
    </div>
  );
}
