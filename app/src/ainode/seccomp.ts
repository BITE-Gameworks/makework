// The system calls the AI Node's browser may make (docs/ai.md, Web pages): Docker's own default list, and the few with
// which Chromium shuts each page in a sandbox of its own inside the container. seccompDefault.json is that list as it is
// (github.com/moby/profiles, seccomp/default.json), so a newer one can replace it.
import defaults from "./seccompDefault.json";

// New namespaces and a root folder of its own, for the processes that run pages.
const sandboxCalls = ["clone", "unshare", "chroot"];

export const browserCalls = () => ({
  ...defaults,
  // The first rule that fits decides, so theirs go.
  syscalls: [
    ...defaults.syscalls.map((rule) => ({ ...rule, names: rule.names.filter((name) => !sandboxCalls.includes(name)) })).filter((rule) => rule.names.length),
    { names: sandboxCalls, action: "SCMP_ACT_ALLOW" },
  ],
});
