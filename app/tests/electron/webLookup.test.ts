import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { connectPublic, createLookup, followPublic, htmlToText, isPublicAddress, parseBingResults, parseSearchResults } from "../../electron/webLookup.js";

const page = (body: string, status = 200, headers: Record<string, string> = { "content-type": "text/html" }) =>
  new Response(body, { status, headers });

describe("isPublicAddress", () => {
  it("refuses other spellings and tunnels of private addresses", () => {
    for (const a of ["::ffff:7f00:1", "::ffff:127.0.0.1", "::ffff:a00:1", "::ffff:a9fe:a9fe", "0:0:0:0:0:ffff:c0a8:1", "::7f00:1", "64:ff9b::7f00:1",
      "2002:7f00:1::", "2001:0:1::", "2001:db8::1", "fe80::1", "fec0::1", "ff02::1", "::", "192.0.0.1", "192.0.2.1", "198.51.100.1", "203.0.113.1", "not an ip"])
      expect(isPublicAddress(a), a).toBe(false);
    for (const a of ["::ffff:808:808", "2a00:1450::1", "2001:4860:4860::8888", "198.18.0.1", "64:ff9b::808:808", "64:ff9b:1::808:808"]) expect(isPublicAddress(a), a).toBe(true);
  });

  it("refuses a name that leads to this machine when connecting", async () => {
    const server = createServer((_request, response) => response.end("private"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    await expect(connectPublic(`http://localhost:${port}/`)).rejects.toThrow("not a public website");
    server.close();
  });

  it("follows no redirect into a private network", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://[::ffff:127.0.0.1]/" } }));
    expect((await followPublic(fetch, "http://8.8.8.8/")).status).toBe(403);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("refuses this machine and private networks", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.20.0.1", "169.254.1.1", "::1", "fd00::1", "::ffff:10.0.0.1"]) expect(isPublicAddress(a)).toBe(false);
    for (const a of ["8.8.8.8", "93.184.216.34", "2606:4700::1111"]) expect(isPublicAddress(a)).toBe(true);
  });
  it("sees the IPv4 address inside IPv6 forms", () => {
    // Written the way URL writes them ([::ffff:127.0.0.1] becomes [::ffff:7f00:1]), with or without brackets.
    for (const a of [
      "::ffff:7f00:1", "[::ffff:7f00:1]", "::ffff:a00:1", "::ffff:c0a8:1", "::7f00:1", "::127.0.0.1", "0:0:0:0:0:ffff:7f00:1",
      "64:ff9b::7f00:1", "64:ff9b::10.0.0.1", "2002:7f00:1::", "2002:c0a8:101::1", "2001:0:4136:e378:8000:63bf:80ff:fffe",
      "ff02::1", "fec0::1", "64:ff9b:1::1", "::", "[::1]",
    ]) expect(isPublicAddress(a), a).toBe(false);
    for (const a of ["::ffff:808:808", "64:ff9b::808:808", "2002:808:808::1", "[2606:4700::1111]", "2a00:1450:4001:80b::200e"])
      expect(isPublicAddress(a), a).toBe(true);
  });
});

describe("text and results", () => {
  it("turns a page into plain text without scripts", () => {
    expect(htmlToText("<head><title>x</title></head><body><script>bad()</script><h1>Hi &amp; bye</h1><p>One</p><p>Two</p></body>")).toBe("Hi & bye\nOne\nTwo");
  });
  it("decodes characters written by number, once", () => {
    expect(htmlToText("<p>it&#x27;s &#34;a&#34;&#160;&#8211; b &amp;#39; &apos;c&apos;&#0;&#xD800;&#x110000;</p>")).toBe("it's \"a\" \u2013 b &#39; 'c'");
  });
  it("marks headings and code blocks where a part of a page is looked for", () => {
    const html = `<header>Menu</header><h1>Kit</h1><h2 id="a"><a href="#a">Making <code>buttons</code></a><svg><path/></svg></h2><p>One &amp; two</p>
      <pre><code><span>def make():</span>\n<span>    # makes one</span>\n<span>    return &quot;b&quot;</span></code></pre><p>After</p><h3>Left open <h2>Last</h2>`;
    expect(htmlToText(html, { marked: true })).toBe([
      "Menu", "# Kit", "## Making buttons", "One & two", '```\ndef make():\n    # makes one\n    return "b"\n```', "After\nLeft open", "## Last",
    ].join("\n\n"));
    expect(htmlToText("<pre><div>a</div><div>  b</div></pre>", { marked: true })).toBe("```\na\n  b\n```");
  });
  it("leaves out what no reader sees, and takes no time for tags that are never closed", () => {
    expect(htmlToText("a<!-- <script> --><style>b</style ><svg><title>c</title></svg>d<svg>e<script>f</script>g")).toBe("a d e g");
    const at = performance.now();
    for (const tag of ["<svg>", "<!--", "<script", "<h1>", "<h1 ", "<pre>", "</pre>"]) htmlToText(tag.repeat(200_000), { marked: true });
    expect(performance.now() - at).toBeLessThan(5000);
  });
  it("reads search results and unwraps redirects", () => {
    const html = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=1">Title <b>A</b></a><a class="result__snippet" href="x">Snippet A</a>';
    expect(parseSearchResults(html)).toEqual([{ title: "Title A", url: "https://example.com/a", snippet: "Snippet A" }]);
  });
});

describe("lookup", () => {
  const resolve = async (host: string) => [{ address: host === "intranet.test" ? "10.0.0.5" : "93.184.216.34" }];
  it("reads a public page, and refuses private hosts, odd schemes and redirects into them", async () => {
    const calls: string[] = [];
    const fetch = async (url: string) => {
      calls.push(url);
      if (url.includes("redirect")) return new Response(null, { status: 302, headers: { location: "http://intranet.test/secret" } });
      return page("<p>Hello world</p>");
    };
    const lookup = createLookup({ fetch, resolve });
    expect(await lookup.read("https://example.com/")).toEqual({ url: "https://example.com/", text: "Hello world", truncated: false });
    await expect(lookup.read("http://127.0.0.1:8080/")).rejects.toThrow(/not a public website/);
    await expect(lookup.read("http://intranet.test/")).rejects.toThrow(/not a public website/);
    await expect(lookup.read("file:///etc/passwd")).rejects.toThrow(/Only http/);
    await expect(lookup.read("https://example.com/redirect")).rejects.toThrow(/not a public website/);
    expect(calls).not.toContain("http://intranet.test/secret");
  });
  it("gives more of a page to what searches in it", async () => {
    const lookup = createLookup({ fetch: async () => page(`<p>${"word ".repeat(20_000)}</p>`), resolve });
    const lengths = await Promise.all([{}, { long: true }].map(async (options) => {
      const { text, truncated } = await lookup.read("https://example.com/", options);
      return [text.length, truncated];
    }));
    expect(lengths).toEqual([[6000, true], [60_000, true]]);
    const titled = createLookup({ fetch: async () => page("<h2>Buttons</h2>"), resolve });
    expect([(await titled.read("https://example.com/")).text, (await titled.read("https://example.com/", { long: true })).text]).toEqual(["Buttons", "## Buttons"]);
  });
  it("reads a web font by what the file is, whatever type the server names", async () => {
    const send = (start: string, type: string) => async () => new Response(Buffer.from(`${start}....`, "latin1"), { status: 200, headers: { "content-type": type } });
    const font = (fetch: () => Promise<Response>, address = "https://a.dev/f.woff2", at = "93.184.216.34") =>
      createLookup({ fetch, resolve: async () => [{ address: at, family: 4 }] }).font(address);
    expect(Buffer.from((await font(send("wOF2", "font/woff2"))).bytes).toString("latin1")).toBe("wOF2....");
    expect((await font(send("\0\x01\0\0", "application/octet-stream"))).bytes).toHaveLength(8);
    await expect(font(send("<htm", "application/octet-stream"))).rejects.toThrow("not a font");
    await expect(font(send("wOF2", "text/html"))).rejects.toThrow("not a font");
    await expect(font(send("wOF2", "font/woff2"), "https://intranet.dev/f.woff2", "10.0.0.5")).rejects.toThrow(/public/);
  });
  it("refuses binary content", async () => {
    const lookup = createLookup({ fetch: async () => page("x", 200, { "content-type": "application/zip" }), resolve });
    await expect(lookup.read("https://example.com/a.zip")).rejects.toThrow(/not a text page/);
  });
});

describe("parseBingResults", () => {
  it("reads the address wrapped in a Bing link", () => {
    const wrapped = Buffer.from("https://example.com/a").toString("base64").replace(/=+$/, "");
    const html = `<li class="b_algo"><h2><a target="_blank" href="https://www.bing.com/ck/a?x=1&amp;u=a1${wrapped}&amp;ntb=1">Title A</a></h2><p>Snippet A</p></li>`;
    expect(parseBingResults(html)).toEqual([{ title: "Title A", url: "https://example.com/a", snippet: "Snippet A" }]);
  });
});
