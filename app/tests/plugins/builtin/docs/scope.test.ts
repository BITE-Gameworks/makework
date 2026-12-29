import { describe, expect, it } from "vitest";
import { inArea, pageFile, pageKey, readRobots, readSitemap, sectionOf, siteOf } from "../../../../src/plugins/builtin/docs/clone/scope";

describe("page addresses", () => {
  it("gives one key to every way a page is linked to", () => {
    for (const same of ["https://www.a.dev/guide/", "http://a.dev/guide", "https://a.dev/guide/index.html#top", "https://A.dev//guide?utm_source=x"])
      expect(pageKey(same), same).toBe("a.dev/guide");
    expect(pageKey("https://a.dev/")).toBe("a.dev");
    expect(pageKey("https://a.dev/v1.2")).toBe("a.dev/v1.2");
    // Pages a program makes are told apart by their query.
    expect(pageKey("https://a.dev/index.php/x.php?title=B")).toBe("a.dev/index.php/x.php?title=B");
  });

  it("knows what isn't a page", () => {
    for (const other of ["mailto:a@b.c", "javascript:alert(1)", "https://a.dev/logo.png", "https://a.dev/docs.zip", "nowhere"]) expect(pageKey(other), other).toBeNull();
  });

  it("names a page's file so it reads when unpacked, inside pages/ only", () => {
    expect(pageFile("a.dev")).toBe("pages/index");
    expect(pageFile("a.dev/learn/state.html")).toBe("pages/learn/state");
    expect(pageFile("a.dev/x/%2e%2e/%2Fetc")).toBe("pages/x/_/_etc");
  });
});

describe("the section around a page", () => {
  it("is what lies below it, else its folder", () => {
    expect(sectionOf("https://react.dev/learn", ["https://react.dev/learn/state", "https://react.dev/reference"])).toEqual({ host: "react.dev", prefix: "/learn" });
    expect(sectionOf("https://react.dev/learn/state", ["https://react.dev/learn"])).toEqual({ host: "react.dev", prefix: "/learn" });
    expect(sectionOf("https://docs.python.org/3/library/index.html", [])).toEqual({ host: "docs.python.org", prefix: "/3/library" });
    expect(sectionOf("https://a.dev/", [])).toEqual({ host: "a.dev", prefix: "" });
  });

  it("ends at whole names", () => {
    const learn = { host: "react.dev", prefix: "/learn" };
    expect(inArea(learn, "https://react.dev/learn")).toBe(true);
    expect(inArea(learn, "https://react.dev/learn/a/b")).toBe(true);
    expect(inArea(learn, "https://react.dev/learning")).toBe(false);
    expect(inArea(learn, "https://react.dev.evil.org/learn/a")).toBe(false);
    expect(inArea(siteOf("https://react.dev/learn"), "https://react.dev/blog")).toBe(true);
  });
});

describe("robots.txt", () => {
  it("follows the longest rule of the group for everyone", () => {
    const robots = readRobots("User-agent: other\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/open\nDisallow: /*.php$\nCrawl-delay: 2\nSitemap: https://a.dev/map.xml");
    expect(robots.allows("https://a.dev/docs")).toBe(true);
    expect(robots.allows("https://a.dev/private/x")).toBe(false);
    expect(robots.allows("https://a.dev/private/open/x")).toBe(true);
    expect(robots.allows("https://a.dev/a.php")).toBe(false);
    expect(robots.allows("https://a.dev/a.php/b")).toBe(true);
    expect(robots).toMatchObject({ delayMs: 2000, sitemaps: ["https://a.dev/map.xml"] });
  });

  it("takes the group that names the app over the one for everyone", () => {
    const robots = readRobots("User-agent: *\nDisallow: /\nUser-agent: a\nUser-agent: MakeWorkBot\nDisallow: /x # not this");
    expect(robots.allows("https://a.dev/docs")).toBe(true);
    expect(robots.allows("https://a.dev/x")).toBe(false);
  });
});

it("reads sitemaps and lists of them", () => {
  expect(readSitemap("<urlset><url><loc> https://a.dev/?a=1&amp;b=2 </loc></url><url><loc>nope</loc></url></urlset>")).toEqual({ maps: false, addresses: ["https://a.dev/?a=1&b=2"] });
  expect(readSitemap("<sitemapindex><sitemap><loc>https://a.dev/1.xml</loc></sitemap></sitemapindex>").maps).toBe(true);
});
