// werift (WebRTC in JavaScript) as a node runs it: the node build bundles it with this change (vite.node.config.ts),
// and the tests load it with the same change (vite.config.ts), so they test what nodes run.
import type { Plugin } from "vite";

// ICE consent (RFC 7675): werift asks each peer "still there?" every 4 to 6 s and fails the connection when no answer
// came in time for 30 s. It waits for each answer only max(500 ms, 2 x RTT + 200 ms), with the RTT measured when the
// connection formed (an idle link) and updated only by answers that came in time. A long upload that fills the
// node's link makes every answer slower than that, so every member connected before it is dropped 30 s later
// (tests/vendor/weriftLoad.test.ts, ADR 0040). Waiting up to 4 s, just under the shortest time to the next check
// (which cancels the last), counts slow answers; a peer that is really gone still fails after 30 s. Both waits change:
// the second is the floor, the first applies when no round trip was measured.
const consentWaitFrom = "var CONSENT_RESPONSE_TIMEOUT = 1e3;\nvar CONSENT_RESPONSE_TIMEOUT_MIN = 500;";
const consentWaitTo = "var CONSENT_RESPONSE_TIMEOUT = 4e3;\nvar CONSENT_RESPONSE_TIMEOUT_MIN = 4e3;";

// `mustApply`: fail the build when werift wasn't changed (a build that bundles it); tests load werift only in some
// files. Either way a werift whose code changed fails, rather than quietly going back to 500 ms.
export function weriftConsent({ mustApply }: { mustApply: boolean }): Plugin {
  let applied = false;
  return {
    name: "makework-werift-consent",
    transform(code, id) {
      if (!/[\\/]werift[\\/]lib[\\/]index\.mjs$/.test(id)) return null;
      if (!code.includes(consentWaitFrom)) this.error("werift changed: its consent waits weren't found (see vite.werift.ts).");
      applied = true;
      return code.replace(consentWaitFrom, consentWaitTo);
    },
    buildEnd(error) {
      if (mustApply && !error && !applied) this.error("werift wasn't found to change (see vite.werift.ts).");
    },
  };
}
