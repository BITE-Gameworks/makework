// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { loopbackOnce } from "../../electron/loopback.js";
import { serviceRedirect, serviceRequest, serviceSignIn } from "../../electron/services.js";
import { readFileSync } from "node:fs";

const publicUrl = async (url: string) => (url.includes("192.168.") ? null : new URL(url));

describe("requests to services", () => {
  it("go only to public https addresses, without following redirects", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response("moved", { status: 302, headers: { location: "https://else.test/", "set-cookie": "a=b" } }));
    expect(await serviceRequest({ fetch, publicUrl }, "https://a.test/x", { method: "POST", body: "b" })).toEqual({
      status: 302, headers: { "content-type": "text/plain;charset=UTF-8", location: "https://else.test/" }, body: "moved",
    });
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: "manual", credentials: "omit" });
    for (const bad of ["http://a.test/", "https://192.168.0.2/", "https://me:secret@a.test/"]) await expect(serviceRequest({ fetch, publicUrl }, bad)).rejects.toThrow(/public https/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("signing in to a service", () => {
  const page = (state: string) => `https://a.test/auth?${new URLSearchParams({ state, redirect_uri: serviceRedirect })}`;
  it("takes only the answer with its own state", async () => {
    const flow = serviceSignIn({ loopbackOnce, openInBrowser: () => {
      void fetch(`${serviceRedirect}?code=bad&state=other`).then(() => fetch(`${serviceRedirect}?code=good&state=s1`));
    } }, page("s1"), "s1");
    expect((await flow.promise).searchParams.get("code")).toBe("good");
  });
  it("opens only https pages that come back here", () => {
    const openInBrowser = vi.fn();
    expect(() => serviceSignIn({ loopbackOnce, openInBrowser }, page("s1").replace("https:", "file:"), "s1")).toThrow();
    expect(() => serviceSignIn({ loopbackOnce, openInBrowser }, "https://a.test/auth?state=s1&redirect_uri=https://b.test", "s1")).toThrow();
    expect(openInBrowser).not.toHaveBeenCalled();
  });
  it("tells the page the same address it listens on", () => {
    expect(readFileSync(new URL("../../electron/preload.cjs", import.meta.url), "utf8")).toContain(`redirect: "${serviceRedirect}"`);
  });
});
