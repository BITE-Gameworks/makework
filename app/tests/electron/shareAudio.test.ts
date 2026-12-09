import { describe, expect, it, vi } from "vitest";
import { linksToMake } from "../../electron/shareAudio.js";

vi.mock("electron", () => ({ app: {} }));

// A PipeWire graph as `pw-dump` lists it: the share's source with its two inputs, and apps playing sound, each with its
// client (a Flatpak app's client names its app id) and its output ports.
function graph({ withSource = true } = {}) {
  const objects: { id: number; type: string; info: Record<string, unknown> }[] = [];
  let next = 30;
  const add = (type: string, info: Record<string, unknown>) => {
    const id = next++;
    objects.push({ id, type: `PipeWire:Interface:${type}`, info });
    return id;
  };
  const source = withSource ? add("Node", { props: { "node.name": "makework_screen_audio", "media.class": "Audio/Source/Virtual" } }) : -1;
  const sourceFL = add("Port", { direction: "input", props: { "node.id": source, "audio.channel": "FL" } });
  const sourceFR = add("Port", { direction: "input", props: { "node.id": source, "audio.channel": "FR" } });
  const playing = (pid: number, channels: string[], appId?: string) => {
    const client = add("Client", { props: { "application.process.id": pid, ...(appId && { "pipewire.access.portal.app_id": appId }) } });
    const node = add("Node", { props: { "media.class": "Stream/Output/Audio", "application.process.id": pid, "client.id": client } });
    return channels.map((channel) => add("Port", { direction: "output", props: { "node.id": node, "audio.channel": channel } }));
  };
  const link = (output: number, input: number) => add("Link", { "output-port-id": output, "input-port-id": input });
  return { objects, sourceFL, sourceFR, playing, link };
}

const onHost = (...pids: number[]) => ({ ownPids: new Set(pids), flatpakId: null });
const inFlatpak = (...pids: number[]) => ({ ownPids: new Set(pids), flatpakId: "com.makework.app" });

describe("which playback goes into the shared sound (Linux)", () => {
  it("links each app's channels to the source's matching inputs, a mono one to both", () => {
    const g = graph();
    const [fl, fr] = g.playing(900, ["FL", "FR"]);
    const [mono] = g.playing(901, ["MONO"]);
    expect(linksToMake(g.objects, onHost(10))).toEqual([[fl, g.sourceFL], [fr, g.sourceFR], [mono, g.sourceFL], [mono, g.sourceFR]]);
  });

  it("leaves out this app's own playback by its process ids", () => {
    const g = graph();
    g.playing(4242, ["FL", "FR"]);
    const [fl] = g.playing(900, ["FL"]);
    expect(linksToMake(g.objects, onHost(4242))).toEqual([[fl, g.sourceFL]]);
  });

  it("links a sandboxed app whose process id inside its sandbox equals one of ours", () => {
    const g = graph();
    const [fl] = g.playing(142, ["FL"], "com.discordapp.Discord");
    expect(linksToMake(g.objects, onHost(142))).toEqual([[fl, g.sourceFL]]);
  });

  it("inside Flatpak, tells its own playback by the app id, not the process id", () => {
    const g = graph();
    g.playing(2, ["FL", "FR"], "com.makework.app");
    const [brave] = g.playing(2, ["FL"], "com.brave.Browser");
    const [host] = g.playing(900, ["FL"]);
    expect(linksToMake(g.objects, inFlatpak(2))).toEqual([[brave, g.sourceFL], [host, g.sourceFL]]);
  });

  it("skips links that exist already", () => {
    const g = graph();
    const [fl, fr] = g.playing(900, ["FL", "FR"]);
    g.link(fl, g.sourceFL);
    expect(linksToMake(g.objects, onHost(10))).toEqual([[fr, g.sourceFR]]);
  });

  it("links nothing while the source isn't there", () => {
    const g = graph({ withSource: false });
    g.playing(900, ["FL", "FR"]);
    expect(linksToMake(g.objects, onHost(10))).toEqual([]);
  });
});
