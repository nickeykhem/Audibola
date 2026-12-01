// src/solo/__tests__/goodreads.test.js — Goodreads shelf widget source:
// the escaped-widget-code parser (against the real Oct-2026 response) and
// the polite one-request shelf loader.
import {
  parseGoodreadsWidget,
  parseGoodreadsUserId,
  goodreadsWidgetUrl,
  latestFromGoodreads,
  coverCut,
} from "../goodreads";
import * as transport from "../transport";

jest.mock("../transport", () => ({
  fetchHtml: jest.fn(async () => {
    const fs = require("fs");
    const path = require("path");
    return fs.readFileSync(path.join(__dirname, "fixtures/goodreads-widget.html"), "utf8");
  }),
}));

describe("Goodreads user id parsing", () => {
  it("accepts bare ids and profile links, rejects junk", () => {
    expect(parseGoodreadsUserId("12345678")).toBe("12345678");
    expect(parseGoodreadsUserId("https://www.goodreads.com/user/show/12345678-nickey")).toBe("12345678");
    expect(parseGoodreadsUserId("  ")).toBe(null);
    expect(parseGoodreadsUserId("nickey")).toBe(null);
  });
  it("slugifies shelf names and keeps ids stable in the URL", () => {
    const url = goodreadsWidgetUrl("42", "Book Club", 50);
    expect(url).toContain("/custom_widget/42?shelf=book-club&widget_id=");
    expect(url).toContain("num_books=50");
  });
});

describe("Goodreads shelf widget parser", () => {
  let fs, raw, path;
  beforeAll(() => {
    fs = require("fs");
    path = require("path");
    raw = fs.readFileSync(path.join(__dirname, "fixtures/goodreads-widget.html"), "utf8");
  });

  it("unwraps the escaped widget_code and reads every book", () => {
    const books = parseGoodreadsWidget(raw);
    expect(books).not.toBe(null);
    expect(books.length).toBeGreaterThan(1);
    const b = books[0];
    expect(b.title).toBe("Biohack");
    expect(b.author).toBe("J.D. Lasica");
    // Book id comes from the cover path, cover upscaled from the 50px thumb.
    expect(b.grBookId).toBe("40124754");
    expect(b.poster).toContain(`40124754.${coverCut(750)}.jpg`);
    expect(coverCut(390)).toBe("_SX600_"); // phone: 600px is 1.8x the grid cell
    expect(coverCut(600)).toBe("_SX1000_"); // Tab S10+ is exactly 600dp wide
    expect(coverCut(450)).toBe("_SX600_"); // even the biggest phones sit <=450dp
    expect(b.stars).toBeNull(); // all-inactive star row reads as "no rating"
  });

  it("returns null for anything that isn't the widget snippet", () => {
    expect(parseGoodreadsWidget("<html><body>login wall</body></html>")).toBe(null);
  });

  it("an empty shelf parses to zero books, not an error", () => {
    expect(parseGoodreadsWidget("var widget_code = '<div class=\"gr_custom_container_1\"><\\/div>';").length).toBe(0);
  });
});

describe("latestFromGoodreads", () => {
  beforeEach(() => transport.fetchHtml.mockClear());

  it("maps shelf entries to engine-shaped rows with a search string", async () => {
    const j = await latestFromGoodreads("7", "to-read", 30);
    expect(j.results.length).toBeGreaterThan(1);
    const first = j.results[0];
    expect(first.id).toBe("gr:40124754");
    expect(first.source).toBe("Goodreads");
    expect(first.title).toBe("Biohack");
    expect(first.author).toBe("J.D. Lasica");
    expect(first.search).toBe("Biohack J.D. Lasica");
    expect(first.cached).toBeNull();
    expect(first.poster).toContain("gr-assets.com");
  });

  it("caches per shelf — repeat calls cost no second request", async () => {
    await latestFromGoodreads("7", "cache-check");
    await latestFromGoodreads("7", "cache-check");
    expect(transport.fetchHtml).toHaveBeenCalledTimes(1);
  });

  it("rejects missing/invalid user ids before any request", async () => {
    await expect(latestFromGoodreads("", "to-read")).rejects.toMatchObject({ code: "grUnset" });
    expect(transport.fetchHtml).not.toHaveBeenCalled();
  });
});

describe("solo settings Goodreads defaults (regression: 'null' string bug on device)", () => {
  // The device once read grUser: "null" because String(null) slipped through
  // the never-configured branch. AsyncStorage is the shared jest mock.
  const AsyncStorage = require("@react-native-async-storage/async-storage");
  const { getSettings, saveGrUserId, DEFAULT_GR_USER } = require("../settings");

  beforeEach(async () => { await AsyncStorage.clear(); });

  it("never-configured ships the default user id", async () => {
    expect((await getSettings()).grUser).toBe(DEFAULT_GR_USER);
  });
  it("explicit blank or off disables the shelf feed", async () => {
    await saveGrUserId("off");
    expect((await getSettings()).grUser).toBe("");
    await saveGrUserId("");
    // Android storage keeps ""; the mock keeps null — both must disable.
    expect((await getSettings()).grUser).toBe("");
  });
  it("a real id is stored and returned trimmed", async () => {
    await saveGrUserId("  9876543  ");
    expect((await getSettings()).grUser).toBe("9876543");
  });
});
