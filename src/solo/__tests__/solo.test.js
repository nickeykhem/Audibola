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
      if (u.includes("audiobookbay.lu") && u.includes("?s=")) return { ok: true, status: 200, text: async () => listHtml };
      if (u.includes("audiobookbay.lu/abss/")) return { ok: true, status: 200, text: async () => detailHtml };
      if (u.includes("checkcached")) return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
      return { ok: false, status: 599, json: async () => ({}), text: async () => "" };
    });

    const engine = require("../engine");
    const j = await engine.search("great expectations", 1);
    expect(Array.isArray(j.results)).toBe(true);
    expect(j.results.length).toBeGreaterThan(0);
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

describe("engine with ABB blocked (the phone's real network condition)", () => {
  const arSearch = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/ar-search.json"), "utf8"));
  const arMeta = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/ar-metadata.json"), "utf8"));

  beforeEach(() => {
    jest.resetModules();
    require("../abb")._resetAbbState();
  });

  function mockFetch({ abbDown }) {
    global.fetch = jest.fn(async (url) => {
      const u = String(url);
      if (abbDown && u.includes("audiobookbay")) throw new TypeError("Network request failed");
      if (u.includes("advancedsearch")) return { ok: true, status: 200, json: async () => arSearch };
      if (u.includes("/metadata/")) return { ok: true, status: 200, json: async () => arMeta };
      if (u.includes("itunes.apple.com") || u.includes("openlibrary")) return { ok: false, status: 599, json: async () => ({}), text: async () => "" };
      return { ok: false, status: 599, json: async () => ({}), text: async () => "" };
    });
  }

  test("search still returns results, flagged Archive.org, plus a warning", async () => {
    mockFetch({ abbDown: true });
    const engine = require("../engine");
    const j = await engine.search("sherlock holmes", 1);
    expect(j.results.length).toBeGreaterThan(0);
    expect(j.results.every((r) => r.id.startsWith("arv:"))).toBe(true);
    expect(j.results.every((r) => r.cached === true)).toBe(true);
    expect(j.results.every((r) => r.source === "Archive.org")).toBe(true);
    expect(j.warnings.join(" ")).toMatch(/AudiobookBay/);
  });

  test("streams for an archive id resolve to direct HTTPS files without TorBox", async () => {
    mockFetch({ abbDown: true });
    const engine = require("../engine");
    const j = await engine.search("sherlock holmes", 1);
    const st = await engine.getStreams(j.results[0].id);
    expect(st.ready).toBe(true);
    expect(st.streams.length).toBeGreaterThan(0);
    expect(st.streams[0].url.startsWith("https://archive.org/download/")).toBe(true);
  });

  test("latest() feed answers from archive alone when ABB is down", async () => {
    mockFetch({ abbDown: true });
    const engine = require("../engine");
    const j = await engine.latest(1);
    expect(j.results.length).toBeGreaterThan(0);
    expect(j.results[0].id.startsWith("arv:")).toBe(true);
  });
});
