/* global test, expect, describe, beforeEach, jest, __dirname, Buffer, require */
import fs from "fs";
import path from "path";
import { bytesToB64url, b64urlToBytes, utf8Bytes, bytesToUtf8 } from "../b64";
import { encodeItemId, decodeItemId } from "../itemid";
import { parseAbbList, parseAbbDetail, qualityScore } from "../abb";
import { parseArchiveSearch, titleOverlap, archiveDownloadUrl } from "../archiveorg";
import { encodeArchiveItemId } from "../itemid";

jest.mock("../settings", () => ({
  getSettings: async () => ({ apiKey: "test-key", abbDomain: "audiobookbay.lu", instantOnly: false }),
}));

const listHtml = fs.readFileSync(path.join(__dirname, "fixtures/abb-list.html"), "utf8");
const tpbJson = fs.readFileSync(path.join(__dirname, "fixtures/apibay-wind.json"), "utf8");
const detailHtml = fs.readFileSync(path.join(__dirname, "fixtures/abb-detail.html"), "utf8");

describe("b64 + itemid (no-Buffer port)", () => {
  test("round-trips UTF-8 through base64url", () => {
    const s = 'Audiobooks — "quotes", éè, 中文, \u201992';
    expect(bytesToUtf8(b64urlToBytes(bytesToB64url(utf8Bytes(s))))).toBe(s);
  });

  test("matches Node Buffer's base64url for the same payload", () => {
    const payload = { h: "abc123", m: null, n: "The Hobbit - J.R.R. Tolkien [M4B]", s: 123456 };
    const expected = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    expect(bytesToB64url(utf8Bytes(JSON.stringify(payload)))).toBe(expected);
  });

  test("itemId round-trips the full payload", () => {
    const item = { infohash: "deadbeef".repeat(5), magnet: "magnet:?xt=urn:btih:deadbeef", name: "Dune - Frank Herbert [MP3]", format: "MP3", bitrate: "128 kbps", size: 1000 };
    const back = decodeItemId(encodeItemId(item));
    expect(back.infohash).toBe(item.infohash);
    expect(back.name).toBe(item.name);
    expect(back.format).toBe("MP3");
    expect(back.size).toBe(1000);
  });

  test("decodes server-minted ids byte-for-byte", () => {
    // A real id from the running server during testing (payload is plain JSON):
    const id = "tbab:" + Buffer.from(JSON.stringify({ h: "be8638eeb378e76e1f06024e67efa31a0fa360fe", n: "X - Y" }), "utf8").toString("base64url");
    const back = decodeItemId(id);
    expect(back.infohash).toBe("be8638eeb378e76e1f06024e67efa31a0fa360fe");
  });
});

describe("ABB parsers against live-page fixtures", () => {
  test("list page yields book links with titles", () => {
    const posts = parseAbbList(listHtml, "audiobookbay.lu");
    expect(posts.length).toBeGreaterThan(3);
    expect(posts.some((p) => /expectations/i.test(p.title))).toBe(true);
    expect(posts[0].detailUrl.startsWith("https://audiobookbay.lu/abss/")).toBe(true);
  });

  test("detail page yields a lowercase 40-char infohash", () => {
    const parsed = parseAbbDetail(detailHtml);
    expect(parsed.infohash).toMatch(/^[0-9a-f]{40}$/);
    expect(Array.isArray(parsed.trackers)).toBe(true);
  });

  test("quality ranking prefers high-bitrate m4b", () => {
    const lo = { bitrate: "64 kbps", format: "MP3", size: 10 * 1024 * 1024 };
    const hi = { bitrate: "128 kbps", format: "M4B Unabridged", size: 400 * 1024 * 1024 };
    expect(qualityScore(hi)).toBeGreaterThan(qualityScore(lo));
  });
});

describe("engine.search end-to-end with mocked network", () => {
  beforeEach(() => {
    jest.resetModules();
  });

  test("fixture HTML becomes app-contract results with ids", async () => {
    const { setChallengeHandler } = require("../transport");
    setChallengeHandler(null);
    // Route every "page" fetch through the fixtures; metadata APIs fail fast.
    global.fetch = jest.fn(async (url) => {
      const u = String(url);
      if (u.includes("apibay.org")) return { ok: true, status: 200, text: async () => tpbJson };
      if (u.includes("audiobookbay.lu") && u.includes("?s=")) return { ok: true, status: 200, text: async () => listHtml };
      if (u.includes("audiobookbay") && u.includes("/abss/")) return { ok: true, status: 200, text: async () => detailHtml };
      if (u.includes("checkcached")) return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
      return { ok: false, status: 599, json: async () => ({}), text: async () => "" };
    });

    const engine = require("../engine");
    const j = await engine.search("great expectations", 1);
    expect(Array.isArray(j.results)).toBe(true);
    expect(j.results.length).toBeGreaterThanOrEqual(2); // two well-formed TPB rows minimum
    // PirateBay first-class; ABB rows ride along when the site answers
    expect(j.results.some((r) => r.source === "PirateBay")).toBe(true);
    expect(j.results.some((r) => r.source === "AudiobookBay")).toBe(true);
    const r = j.results[0];
    expect(r.id.startsWith("tbab:")).toBe(true);
    expect(r.type).toBe("audiobook");
    expect(typeof r.title).toBe("string");
    expect("cached" in r).toBe(true);
    expect(r.sizeText === null || typeof r.sizeText === "string").toBe(true);
    // ids must decode back to a torrent for stream resolution
    expect(decodeItemId(r.id).infohash).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("archive.org source (fixtures captured from the phone's network)", () => {
  const arSearch = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/ar-search.json"), "utf8"));
  const arMeta = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/ar-metadata.json"), "utf8"));

  test("search JSON → seeds with creator; junk titles stripped", () => {
    const seeds = parseArchiveSearch(arSearch);
    expect(seeds.length).toBe(8);
    expect(seeds[0].identifier).toBeTruthy();
    expect(seeds.every((s) => !s.title.includes(" / "))).toBe(true);
    expect(seeds.some((s) => /Conan Doyle/i.test(s.creator || ""))).toBe(true);
  });

  test("titleOverlap keeps real matches and drops full-text noise", () => {
    expect(titleOverlap("moby dick", "Moby Dick; or, the Whale")).toBe(true);
    expect(titleOverlap("project hail mary", "Defragmentation")).toBe(false);
    expect(titleOverlap("sherlock holmes", "The Adventures of Sherlock Holmes")).toBe(true);
  });

  test("download URLs escape spaces and nested paths", () => {
    expect(archiveDownloadUrl("abc", "01 The Call of the Wild.mp3"))
      .toBe("https://archive.org/download/abc/01%20The%20Call%20of%20the%20Wild.mp3");
    expect(archiveDownloadUrl("abc", "disc 1/track.mp3")).toContain("disc%201/track.mp3");
  });

  test("arv: ids round-trip for direct-play books", () => {
    const id = encodeArchiveItemId({ archiveId: "advofsherlockholmes_2010_librivox", name: "The Adventures - Arthur Conan Doyle" });
    expect(id.startsWith("arv:")).toBe(true);
    const back = decodeItemId(id);
    expect(back.archiveId).toBe("advofsherlockholmes_2010_librivox");
    expect(back.name).toContain("Adventures");
  });

  test("expandArchiveItem prefers the single M4B over the loose MP3 set", async () => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => arMeta }));
    const { expandArchiveItem } = require("../archiveorg");
    const done = await expandArchiveItem({ identifier: "advofsherlockholmes_2010_librivox", title: "The Adventures of Sherlock Holmes", creator: "Arthur Conan Doyle" });
    expect(done.files.length).toBe(1);
    expect(done.files[0].name.endsWith(".m4b")).toBe(true);
    expect(done.format).toBe("M4B");
    expect(done.url || done.files[0].url).toContain("archive.org/download");
    global.fetch = undefined;
  });
});

describe("engine with ABB blocked (no Archive.org substitution)", () => {
  const arMeta = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/ar-metadata.json"), "utf8"));

  beforeEach(() => {
    jest.resetModules();
    require("../abb")._resetAbbState();
  });

  function mockFetch({ abbDown }) {
    global.fetch = jest.fn(async (url) => {
      const u = String(url);
      if (abbDown && u.includes("audiobookbay")) throw new TypeError("Network request failed");
      if (u.includes("/metadata/")) return { ok: true, status: 200, json: async () => arMeta };
      return { ok: false, status: 599, json: async () => ({}), text: async () => "" };
    });
    return global.fetch;
  }

  test("with ABB down, search resolves on PirateBay alone — ABB degrades to a warning", async () => {
    const f = mockFetch({ abbDown: true });
    f.mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes("audiobookbay")) throw new TypeError("Network request failed");
      if (u.includes("apibay.org")) return { ok: true, status: 200, text: async () => tpbJson };
      if (u.includes("checkcached")) return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
      return { ok: false, status: 599, json: async () => ({}), text: async () => "" };
    });
    const engine = require("../engine");
    const j = await engine.search("sherlock holmes", 1);
    expect(j.results.every((r) => r.source === "PirateBay")).toBe(true);
    expect(j.warnings.join(" ")).toMatch(/audiobookbay/i);
  });

  test("only a DOUBLE failure (TPB and ABB) surfaces the error card", async () => {
    mockFetch({ abbDown: true }); // both hosts hit the 599/down stubs
    const engine = require("../engine");
    await expect(engine.search("sherlock holmes", 1)).rejects.toThrow(/PirateBay[\s\S]*AudiobookBay|AudiobookBay[\s\S]*PirateBay|didn't answer/);
  });

  test("latest() rejects with an AudiobookBay explanation when ABB is down", async () => {
    mockFetch({ abbDown: true });
    const engine = require("../engine");
    await expect(engine.latest(1)).rejects.toThrow(/AudiobookBay/);
  });

  test("arv: ids from earlier library saves still stream (decode kept alive)", async () => {
    mockFetch({ abbDown: true });
    const engine = require("../engine");
    const id = encodeArchiveItemId({ archiveId: "advofsherlockholmes_2010_librivox", name: "The Adventures - Arthur Conan Doyle" });
    const st = await engine.getStreams(id);
    expect(st.ready).toBe(true);
    expect(st.streams.length).toBeGreaterThan(0);
    expect(st.streams[0].url.startsWith("https://archive.org/download/")).toBe(true);
  });
});

describe("source ranking + Discover browse contract", () => {
  const arSearch = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/ar-search.json"), "utf8"));
  const arMeta = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/ar-metadata.json"), "utf8"));

  beforeEach(() => {
    jest.resetModules();
    require("../abb")._resetAbbState();
  });

  function mockNetwork({ luDown = false, isWorks = false } = {}) {
    global.fetch = jest.fn(async (url) => {
      const u = String(url);
      if (u.includes("audiobookbay.lu") && luDown) throw new TypeError("Network request failed");
      if (u.includes("audiobookbay.is") && !isWorks) throw new TypeError("Network request failed");
      if (u.includes("audiobookbay") && u.includes("/abss/")) return { ok: true, status: 200, text: async () => detailHtml };
      if (u.includes("audiobookbay")) return { ok: true, status: 200, text: async () => listHtml };
      if (u.includes("apibay.org")) return { ok: true, status: 200, text: async () => tpbJson };
      if (u.includes("advancedsearch")) return { ok: true, status: 200, json: async () => arSearch };
      if (u.includes("/metadata/")) return { ok: true, status: 200, json: async () => arMeta };
      return { ok: false, status: 599, json: async () => ({}), text: async () => "" };
    });
  }

  test("Discover keeps uncached ABB homepage books even with instant-only on", async () => {
    jest.doMock("../settings", () => ({
      getSettings: async () => ({ apiKey: "test-key", abbDomain: "audiobookbay.lu", instantOnly: true }),
    }));
    mockNetwork();
    const engine = require("../engine");
    const j = await engine.latest(1);
    const srcs = j.results.map((r) => r.source);
    // ABB answered → the feed is PURE AudiobookBay homepage. No free-book filler.
    expect(srcs.length).toBeGreaterThan(0);
    expect(srcs.every((s) => s === "AudiobookBay")).toBe(true);
    // uncached torrents must survive browse filtering (⚡ badge only informs)
    expect(j.results.some((r) => !r.cached)).toBe(true);
  });

  test("search merges both sources when both answer", async () => {
    jest.doMock("../settings", () => ({
      getSettings: async () => ({ apiKey: "test-key", abbDomain: "audiobookbay.lu", instantOnly: false }),
    }));
    mockNetwork();
    const engine = require("../engine");
    const j = await engine.search("sherlock holmes", 1);
    expect(j.results.some((r) => r.source === "PirateBay")).toBe(true);
    expect(j.results.some((r) => r.source === "AudiobookBay")).toBe(true);
  });

  test("fresh indie release: TPB empty, ABB has it → results still appear (Royal Gambit case)", async () => {
    jest.doMock("../settings", () => ({
      getSettings: async () => ({ apiKey: "test-key", abbDomain: "audiobookbay.lu", instantOnly: false }),
    }));
    mockNetwork();
    global.fetch = jest.fn(async (url) => {
      const u = String(url);
      if (u.includes("apibay.org")) return { ok: true, status: 200, text: async () => '[{"id":"0","name":"No results","info_hash":"0000000000000000000000000000000000000000","seeders":"0","leechers":"0","size":"0"}]' };
      if (u.includes("audiobookbay") && u.includes("/abss/")) return { ok: true, status: 200, text: async () => detailHtml };
      if (u.includes("audiobookbay")) return { ok: true, status: 200, text: async () => listHtml };
      if (u.includes("checkcached")) return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
      return { ok: false, status: 599, json: async () => ({}), text: async () => "" };
    });
    const engine = require("../engine");
    const j = await engine.search("royal gambit", 1);
    expect(j.results.length).toBeGreaterThan(0);
    expect(j.results.every((r) => r.source === "AudiobookBay")).toBe(true);
  });

  test("partial paint: PirateBay results reach onUpdate before an answering ABB lands", async () => {
    jest.doMock("../settings", () => ({
      getSettings: async () => ({ apiKey: "test-key", abbDomain: "audiobookbay.lu", instantOnly: false }),
    }));
    mockNetwork();
    global.fetch = jest.fn(async (url) => {
      const u = String(url);
      if (u.includes("apibay.org")) return { ok: true, status: 200, text: async () => tpbJson };
      if (u.includes("audiobookbay")) {
        await new Promise((r) => setTimeout(r, 800)); // ABB answers slowly, but in time
        return u.includes("/abss/")
          ? { ok: true, status: 200, text: async () => detailHtml }
          : { ok: true, status: 200, text: async () => listHtml };
      }
      if (u.includes("checkcached")) return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
      return { ok: false, status: 599, json: async () => ({}), text: async () => "" };
    });
    const engine = require("../engine");
    const t0 = Date.now();
    const partials = [];
    const j = await engine.search("sherlock holmes", 1, (p) => { partials.push({ t: Date.now() - t0, p }); });
    expect(partials.length).toBe(1);
    expect(partials[0].p.partial).toBe(true);
    expect(partials[0].t).toBeLessThan(600); // strictly before ABB's 800 ms answer
    expect(j.results.some((r) => r.source === "AudiobookBay")).toBe(true); // merged final
  });

  test("domain chain still falls through for BROWSING (.lu blocked → .is)", async () => {
    jest.doMock("../settings", () => ({
      getSettings: async () => ({ apiKey: "test-key", abbDomain: "audiobookbay.lu", instantOnly: false }),
    }));
    mockNetwork({ luDown: true, isWorks: true });
    const engine = require("../engine");
    const j = await engine.latest(1);
    expect(j.results.some((r) => r.source === "AudiobookBay")).toBe(true);
  });
});

describe("linkimport (paste-a-link)", () => {
  beforeEach(() => {
    jest.resetModules();
    require("../abb")._resetAbbState();
  });

  test("magnet link yields id-decodable item with trackers", async () => {
    const { parseImportLink } = require("../linkimport");
    const m = "magnet:?xt=urn:btih:be8638eeb378e76e1f06024e67efa31a0fa360fe&dn=Dune%20-%20Frank%20Herbert%20%5BM4B%5D&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce";
    const item = await parseImportLink(m);
    expect(item.infohash).toBe("be8638eeb378e76e1f06024e67efa31a0fa360fe");
    expect(item.name).toContain("Dune");
    expect(item.trackers.length).toBeGreaterThan(0);
  });

  test("ABB detail page URL → infohash, title, cover from the fixture page", async () => {
    require("../transport").setChallengeHandler(null);
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => detailHtml }));
    const { parseImportLink } = require("../linkimport");
    const item = await parseImportLink("https://audiobookbay.is/abss/some-audiobook/");
    expect(item.infohash).toMatch(/^[0-9a-f]{40}$/);
    expect(item.magnet).toContain("xt=urn:btih:" + item.infohash);
    expect(item.name.length).toBeGreaterThan(3);
    expect(item.name).not.toMatch(/Audiobook Bay$/i);
  });

  test("page without any torrent → readable error, not a crash", async () => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => "<html><title>Random page</title></html>" }));
    const { parseImportLink } = require("../linkimport");
    await expect(parseImportLink("https://example.com/not-a-book")).rejects.toThrow(/No torrent found/);
  });

  test("non-link input is rejected with guidance", async () => {
    const { parseImportLink } = require("../linkimport");
    await expect(parseImportLink("dune part one")).rejects.toThrow(/link or a magnet/);
  });

  test("engine.importLink returns one shaped, navigable result", async () => {
    jest.doMock("../settings", () => ({
      getSettings: async () => ({ apiKey: "test-key", instantOnly: false }),
    }));
    require("../transport").setChallengeHandler(null);
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => detailHtml }));
    const engine = require("../engine");
    const j = await engine.importLink("https://audiobookbay.is/abss/a-book/");
    expect(j.results.length).toBe(1);
    const r = j.results[0];
    expect(r.id.startsWith("tbab:")).toBe(true);
    expect(r.source).toBe("AudiobookBay");
    expect(decodeItemId(r.id).infohash).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("instant-only override (start TorBox download anyway)", () => {
  const HASH = "be8638eeb378e76e1f06024e67efa31a0fa360fe";

  beforeEach(() => {
    jest.resetModules();
    require("../abb")._resetAbbState();
  });

  function mockTorbox({ inList = false } = {}) {
    const calls = [];
    global.fetch = jest.fn(async (url, opts = {}) => {
      const u = String(url);
      calls.push({ u, method: opts.method || "GET", body: opts.body });
      if (u.includes("checkcached")) return { ok: true, json: async () => ({ success: true, data: {} }) };
      if (u.includes("createtorrent")) return { ok: true, json: async () => ({ success: true, data: { torrent_id: 77 } }) };
      if (u.includes("mylist")) return { ok: true, json: async () => inList ? ({ success: true, data: [{ id: 77, hash: HASH, files_ready: true, error: null }] }) : ({ success: true, data: [] }) };
      return { ok: true, json: async () => ({ success: true, data: {} }) };
    });
    return calls;
  }

  function withSettings(instantOnly) {
    jest.doMock("../settings", () => ({
      getSettings: async () => ({ apiKey: "test-key", instantOnly }),
    }));
  }

  test("instant-only blocks without queuing anything on TorBox", async () => {
    withSettings(true);
    const calls = mockTorbox();
    const engine = require("../engine");
    const id = encodeItemId({ infohash: HASH, name: "Royal Gambit - Test" });
    const st = await engine.getStreams(id);
    expect(st.ready).toBe(false);
    expect(st.instantBlocked).toBe(true);
    expect(calls.some((c) => c.u.includes("createtorrent"))).toBe(false);
  });

  test("force=true adds the torrent (no add_only_if_cached) even in instant-only", async () => {
    withSettings(true);
    const calls = mockTorbox();
    const engine = require("../engine");
    const id = encodeItemId({ infohash: HASH, name: "Royal Gambit - Test" });
    const st = await engine.getStreams(id, { force: true });
    const add = calls.find((c) => c.u.includes("createtorrent"));
    expect(add).toBeTruthy();
    expect(add.method).toBe("POST");
    // FormData with the flag ABSENT → TorBox will fetch it, not just check cache
    expect(add.body instanceof FormData ? add.body.get("add_only_if_cached") : null).toBeFalsy();
    expect(st.ready).toBe(false); // queued, files not there yet
    expect(st.instantBlocked).toBeFalsy();
  });

  test("instant-only off: normal path queues without any override", async () => {
    withSettings(false);
    const calls = mockTorbox();
    const engine = require("../engine");
    const id = encodeItemId({ infohash: HASH, name: "Royal Gambit - Test" });
    await engine.getStreams(id);
    expect(calls.some((c) => c.u.includes("createtorrent"))).toBe(true);
  });
});

describe("ABB politeness pass (2026-12): lowercase, pacing, RSS latest", () => {
  beforeEach(() => {
    jest.resetModules();
    require("../abb")._resetAbbState();
    require("../transport").setChallengeHandler(null);
  });

  const feedXml = [
    '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>AudioBook Bay (ABB)</title>',
    "<item><title><![CDATA[Test Book - Test Author [MP3]]]></title><link>https://audiobookbay.lu/abss/test-book/</link></item>",
    "<item><title>Another &amp; More - Some Author</title><link>https://audiobookbay.lu/abss/another-more/</link></item>",
    "</channel></rss>",
  ].join("");

  test("search query is lowercased before it hits ?s=", async () => {
    const f = jest.fn(async (url) => {
      const u = String(url);
      if (u.includes("/abss/")) return { ok: true, status: 200, text: async () => detailHtml };
      return { ok: true, status: 200, text: async () => listHtml };
    });
    global.fetch = f;
    const abb = require("../abb");
    const res = await abb.searchAudiobookBay({ abbDomain: "audiobookbay.lu" }, "The Name of the Wind", 1);
    expect(String(f.mock.calls[0][0])).toContain("?s=the%20name%20of%20the%20wind");
    expect(res.items.length).toBeGreaterThan(0);
  }, 20000);

  test("persistent homepage redirect surfaces as a cooldown error, never archive noise", async () => {
    const noMarker = listHtml.replace(/archiveTitle/g, "otherMarker");
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => noMarker }));
    const abb = require("../abb");
    await expect(abb.searchAudiobookBay({ abbDomain: "audiobookbay.lu" }, "dune", 1)).rejects.toThrow(/redirecting searches/i);
  });

  test("latest() renders from ONE homepage request — book pages stay lazy", async () => {
    const f = jest.fn(async (url) => {
      const u = String(url);
      if (u.includes("/abss/")) throw new Error(`book page fetched eagerly: ${u}`);
      return { ok: true, status: 200, text: async () => listHtml };
    });
    global.fetch = f;
    const abb = require("../abb");
    const res = await abb.latestAudiobookBay({ abbDomain: "audiobookbay.lu" }, 1);
    expect(String(f.mock.calls[0][0])).toBe("https://audiobookbay.lu/");
    expect(f.mock.calls.length).toBe(1); // ONE request renders the whole feed
    expect(res.items.length).toBeGreaterThan(0);
    expect(res.items[0].infohash).toBe(null); // hash deferred to open time
    expect(res.items[0].detailUrl).toContain("/abss/");
  });

  test("latest() falls back to the RSS feed when the homepage can't answer", async () => {
    const f = jest.fn(async (url) => {
      const u = String(url);
      if (u === "https://audiobookbay.lu/") throw new TypeError("Network request failed");
      if (u.includes("/feed")) return { ok: true, status: 200, text: async () => feedXml };
      throw new Error(`unexpected fetch: ${u}`);
    });
    global.fetch = f;
    const abb = require("../abb");
    const res = await abb.latestAudiobookBay({ abbDomain: "audiobookbay.lu" }, 1);
    expect(res.items.length).toBe(2);
    expect(res.items.every((i) => i.infohash === null)).toBe(true);
  });

  test("list rows carry the post's real cover image and detail url", () => {
    const { parseAbbList } = require("../abb");
    const rows = parseAbbList(listHtml, "audiobookbay.lu");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].detailUrl).toContain("/abss/");
    expect(rows[0].poster).toMatch(/^https:\/\//);
  });

  test("lazy Discover ids round-trip detailUrl without a hash", () => {
    const id = encodeItemId({ infohash: null, magnet: null, name: "Lazy - Author", detailUrl: "https://audiobookbay.lu/abss/lazy/" });
    const back = decodeItemId(id);
    expect(back.infohash).toBe(null);
    expect(back.detailUrl).toBe("https://audiobookbay.lu/abss/lazy/");
  });

  test("getStreams hydrates a lazy Discover row from its book page on open", async () => {
    const f = jest.fn(async (url) => {
      const u = String(url);
      if (u.includes("/abss/")) return { ok: true, status: 200, text: async () => detailHtml };
      if (u.includes("checkcached")) return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
      if (u.includes("createtorrent")) return { ok: true, status: 200, json: async () => ({ success: true, data: { torrent_id: 5 } }) };
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });
    global.fetch = f;
    const engine = require("../engine");
    const id = encodeItemId({ infohash: null, magnet: null, name: "Lazy Book - Author", detailUrl: "https://audiobookbay.lu/abss/lazy-book/" });
    const st = await engine.getStreams(id);
    expect(f.mock.calls.some((c) => String(c[0]).includes("/abss/lazy-book/"))).toBe(true);
    const add = f.mock.calls.find((c) => String(c[0]).includes("createtorrent"));
    expect(add).toBeTruthy();
    const body = add[1] && add[1].body;
    const magnet = body instanceof FormData ? body.get("magnet") : String(body);
    expect(magnet).toMatch(/btih:[0-9a-f]{40}/); // hash came from the book page
    expect(st.ready).toBe(false); // queued, files not there yet
  }, 20000);

  test("parseAbbFeed decodes CDATA/entities and rewrites hosts to the serving domain", () => {
    const { parseAbbFeed } = require("../abb");
    const rows = parseAbbFeed(feedXml, "audiobookbay.is");
    expect(rows.length).toBe(2);
    expect(rows[0].detailUrl).toBe("https://audiobookbay.is/abss/test-book/");
    expect(rows[1].title).toBe("Another & More - Some Author");
  });
});
