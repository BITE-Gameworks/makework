// Chromium for web pages on the AI Node (docs/ai.md, Web pages): Debian's own package, put into an image of this
// computer's own, and the container each private window runs in. Such a container has no network. Its pages reach the
// public web through one socket (electron/publicProxy.js at the other end), and the AI Node drives it through another.
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PageSize } from "../core/pageStream";
import { containerName, ownLabel } from "./containers";
import type { ContainerPlan } from "./docker";
import { browserCalls } from "./seccomp";

export const baseImage = "docker.io/library/debian:stable-slim";
export const browserImage = "localhost/makework-browser:latest";
export const versionLabel = "org.opencontainers.image.version";

const mb = 1024 ** 2;
const windowMemory = 1536 * mb;
const userInside = 1000;
const home = "/home/browser";
const shared = "/run/makework";
const policies = "/etc/chromium/policies/managed";
// The start script's code where the computer lets no program in a container make a sandbox of its own.
export const noSandboxCode = 77;

const packages = ["chromium", "socat", "fonts-liberation", "fonts-noto-core", "fonts-noto-color-emoji", "fonts-wqy-zenhei"];

const installScript = `set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -qq --no-install-recommends --print-uris ${packages.join(" ")} | awk '{ size += $3 } END { print "makework-size " size }'
apt-get install -qq -y --no-install-recommends -o APT::Status-Fd=1 -o Acquire::Retries=3 ${packages.join(" ")}
useradd --uid ${userInside} --home-dir ${home} browser
mkdir -p ${policies} ${home}
echo "makework-version $(dpkg-query -W -f '\${Version}' chromium)"
rm -rf /var/lib/apt/lists/* /var/cache/apt/* /var/log/*
`;

export function installPlan(tag: string): ContainerPlan {
  return {
    name: containerName(tag, "browser-install"), image: baseImage, entrypoint: ["/bin/sh", "-c"], cmd: [installScript], env: {}, labels: { [ownLabel]: tag },
    mounts: [], nvidia: [], devices: [], port: null, containerPort: 0,
  };
}

// How far the installation is, from what apt prints: `total` bytes to download, then none while it unpacks them.
export function installProgress(onProgress: (done: number, total: number | null) => void) {
  let rest = "";
  let total = 0;
  let version = "";
  return {
    onText(text: string) {
      const lines = (rest + text).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        const [, what, value] = /^(makework-size|makework-version|dlstatus|pmstatus)[ :](.*)$/.exec(line) ?? [];
        if (what === "makework-size") total = Number(value) || 0;
        else if (what === "makework-version") version = value.trim();
        else if (what === "dlstatus" && total) onProgress(Math.round(Number(value.split(":")[1]) / 100 * total) || 0, total);
        else if (what === "pmstatus") onProgress(0, null);
      }
    },
    // "156.0.8078.159-1~deb13u1" without Debian's part.
    version: () => version.split("-")[0],
  };
}

// Only the public web, nothing asked of the person, and nothing kept or sent to Google.
const policy = {
  URLBlocklist: ["file://*", "chrome://*", "chrome-untrusted://*", "devtools://*", "view-source:*", "ftp://*"],
  SSLErrorOverrideAllowed: false, QuicAllowed: false, DnsOverHttpsMode: "off",
  DefaultGeolocationSetting: 2, DefaultNotificationsSetting: 2, DefaultClipboardSetting: 2, DefaultLocalFontsSetting: 2, DefaultSensorsSetting: 2,
  DefaultWebUsbGuardSetting: 2, DefaultWebBluetoothGuardSetting: 2, DefaultSerialGuardSetting: 2, DefaultWebHidGuardSetting: 2,
  DefaultFileSystemReadGuardSetting: 2, DefaultFileSystemWriteGuardSetting: 2,
  VideoCaptureAllowed: false, AudioCaptureAllowed: false, ScreenCaptureAllowed: false, PrintingEnabled: false,
  PasswordManagerEnabled: false, AutofillAddressEnabled: false, AutofillCreditCardEnabled: false, SpellcheckEnabled: false, TranslateEnabled: false,
  BrowserSignin: 0, SyncDisabled: true, MetricsReportingEnabled: false, SafeBrowsingProtectionLevel: 0, SearchSuggestEnabled: false,
  AlternateErrorPagesEnabled: false, NetworkPredictionOptions: 2, BackgroundModeEnabled: false, ComponentUpdatesEnabled: false, BrowserNetworkTimeQueriesEnabled: false,
};

const flags = [
  "--headless", "--remote-debugging-pipe", `--user-data-dir=${home}/profile`, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--mute-audio",
  "--disable-background-networking", "--disable-component-update", "--disable-domain-reliability", "--disable-breakpad", "--no-pings", "--password-store=basic",
  // Some of its parts look for updates all the same, and tell about the computer. Here they ask an address that is refused.
  "--component-updater=url-source=https://127.0.0.1/",
  // The person's own wheel or touchpad moves smoothly already; each step in between would be one more picture to send.
  "--disable-smooth-scrolling",
  "--proxy-server=socks5://127.0.0.1:1080", "--proxy-bypass-list=<-loopback>", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
];

const startScript = `unshare --user true 2>/dev/null || exit ${noSandboxCode}
socat TCP-LISTEN:1080,bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:${shared}/web.sock &
exec nice socat UNIX-CONNECT:${shared}/devtools.sock EXEC:"sh ${shared}/browser.sh",fdin=3,fdout=4
`;

const major = (version: string) => String(Number.parseInt(version, 10) || 140);
const smallestTablet = 600;

// Sites choose their layout for phones by what a browser calls itself: for Emulation.setUserAgentOverride, null when the
// person has a larger screen.
export const phoneAgent = (version: string, { width, height, touch }: PageSize) => touch && Math.min(width, height) < smallestTablet ? {
  userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major(version)}.0.0.0 Mobile Safari/537.36`,
  platform: "Linux armv81",
  userAgentMetadata: {
    brands: [{ brand: "Not:A-Brand", version: "8" }, { brand: "Chromium", version: major(version) }],
    fullVersionList: [], platform: "Android", platformVersion: "", architecture: "", model: "", mobile: true,
  },
} : null;

// `language`: what its pages are asked for in. `scale`: its screen's pixels for each of a page's.
export interface BrowserOptions { version: string; language: string; scale: number }

// A person sits in front of it, so it goes by Chromium's usual name and not by that of its mode without a screen.
const browserScript = ({ version, language, scale }: BrowserOptions) =>
  `exec chromium ${[...flags, `--accept-lang=${language}`, `--force-device-scale-factor=${scale}`].map((flag) => `'${flag}'`).join(" ")} \\
  '--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major(version)}.0.0.0 Safari/537.36' about:blank
`;

// What a window's container reads, in `folder` beside its two sockets. The container's own user must be able to read it.
export async function writeWindowFolder(folder: string, options: BrowserOptions): Promise<void> {
  await mkdir(join(folder, "policy"));
  await writeFile(join(folder, "start.sh"), startScript);
  await writeFile(join(folder, "browser.sh"), browserScript(options));
  await writeFile(join(folder, "policy", "makework.json"), JSON.stringify(policy));
  for (const [name, mode] of [["", 0o755], ["policy", 0o755], ["start.sh", 0o644], ["browser.sh", 0o644], ["policy/makework.json", 0o644]] as const) await chmod(join(folder, name), mode);
}

// `calls`: as docker.ts takes them.
export function windowPlan(tag: string, name: string, folder: string, calls: string): ContainerPlan {
  return {
    name: containerName(tag, `window-${name}`), image: browserImage, entrypoint: ["/bin/sh"], cmd: [`${shared}/start.sh`], env: { HOME: home }, labels: { [ownLabel]: tag },
    mounts: [[folder, shared], [join(folder, "policy"), policies]], nvidia: [], devices: [], port: null, containerPort: 0,
    locked: {
      user: `${userInside}:${userInside}`, memory: windowMemory, processes: 1024, writable: { "/tmp": 256, [home]: 512 },
      browser: { calls, sharedMemory: 256 * mb },
    },
  };
}

export const callsText = () => JSON.stringify(browserCalls());
