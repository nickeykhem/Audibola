// src/solo/__tests__/piratebay.test.js — apibay.org row mapping + politeness cache.
import * as transport from "../transport";

jest.mock("../transport", () => ({
  fetchHtml: jest.fn(async () => "[]"),
}));

describe("PirateBay via apibay.org", () => {
  const fs = require("fs");
  const path = require("path");
  const raw = fs.readFileSync(path.join(__dirname, "fixtures/apibay-wind.json"), "utf8");

  it("builds the audiobooks-category search URL, lowercased", () => {
    const { pirateBayUrl } = require("../piratebay");
    expect(pirateBayUrl("The Name of the Wind")).toBe("https://apibay.org/q.php?q=the%20name%20of%20the%20wind&cat=102");
  });

  it("maps rows to engine torrents and drops sentinels/junk", () => {
    const { parsePirateBayRows } = require("../piratebay");
    const items = parsePirateBayRows(raw);
    expect(items.length).toBe(2); // id "0" and the hashless row gone
    const a = items[0];
    expect(a.infohash).toBe("09107eab84ac1b5d0f37b67f1a2e4c7e3007d4a5");
    expect(a.magnet).toBe("magnet:?xt=urn:btih:09107eab84ac1b5d0f37b67f1a2e4c7e3007d4a5");
    expect(a.seeders).toBe(21);
    expect(a.size).toBe(1207200987);
    expect(a.tracker).toBe("PirateBay");
    expect(items[1].name).toBe("Patrick Rothfuss - The Name of the Wind"); // whitespace collapsed
  });

  it("non-JSON answers throw a shape error, not a crash", () => {
    const { parsePirateBayRows } = require("../piratebay");
    expect(() => parsePirateBayRows("<html>Cloudflare says no</html>")).toThrow(/unexpected/i);
  });

  it("searchPirateBay caches per query — a repeat search costs no request", async () => {
    const transport = require("../transport");
    const spy = jest.spyOn(transport, "fetchHtml").mockResolvedValue(raw);
    const { searchPirateBay } = require("../piratebay");
    const first = await searchPirateBay("cached probe query");
    const second = await searchPirateBay("CACHED PROBE QUERY"); // case-folded to one cache key
    expect(first.length).toBe(2);
    expect(second.length).toBe(2);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
