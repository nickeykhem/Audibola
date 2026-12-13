/* global test, expect, describe */
// "Read along" logic (4.9.0). The FS surface is mocked; everything under test
// is pure or runs on a real JSZip-built epub (JSZip is pure JS, no mock needed).
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///data/docs/",
  EncodingType: { Base64: "base64" },
  makeDirectoryAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
  readDirectoryAsync: jest.fn(async () => []),
  readAsStringAsync: jest.fn(async () => ""),
  writeAsStringAsync: jest.fn(async () => {}),
  downloadAsync: jest.fn(async () => ({ status: 200 })),
  copyAsync: jest.fn(async () => {}),
}));
jest.mock("../solo/settings", () => ({ getTorboxKey: jest.fn(async () => "k") }));

import JSZip from "jszip";
import {
  stripHtml, decodeEntities, pickSpineHrefs, paginate,
  pageForPosition, positionForPage, ebookDirFor,
  parseGutendex, parseIaSearch, pickIaFile, parseApibayEbooks,
  parseOpenLibrary, sanitizeQuery, iaQueryVariants, browserSearchLinks, importEbookFile,
  searchEbooks, epubTextFromBase64, epubFromBase64,
  normalizeAnchors, addAnchor, pageForAnchoredPosition, positionForAnchoredPage,
  chaptersWithPages, chapterForPage, loadEbookAnchors, saveEbookAnchors,
} from "../ebooks";

describe("ebook page sync math", () => {
  test("pageForPosition maps audio fraction to pages", () => {
    expect(pageForPosition(0, 100, 10)).toBe(0);
    expect(pageForPosition(50, 100, 10)).toBe(5);
    expect(pageForPosition(99.9, 100, 10)).toBe(9);
    expect(pageForPosition(120, 100, 10)).toBe(9); // clamped
    expect(pageForPosition(0, 0, 10)).toBe(0); // no duration yet
    expect(pageForPosition(10, 100, 0)).toBe(0); // no pages
  });
  test("positionForPage lands mid-page and round-trips", () => {
    expect(positionForPage(0, 10, 100)).toBe(5);
    expect(positionForPage(9, 10, 100)).toBe(95);
    // The page for the position a page produced is that same page.
    for (let p = 0; p < 10; p++) {
      expect(pageForPosition(positionForPage(p, 10, 100), 100, 10)).toBe(p);
    }
  });
});

describe("paginate", () => {
  test("splits long text at word boundaries", () => {
    const text = "word ".repeat(1000).trim(); // ~5000 chars
    const pages = paginate(text, 1000);
    expect(pages.length).toBeGreaterThan(4);
    for (const p of pages) expect(p.length).toBeLessThanOrEqual(1000);
    // No word is cut: joining restores the original word sequence.
    expect(pages.join(" ").split(/\s+/).filter(Boolean).length).toBe(1000);
  });
  test("short text is one page; blank tail does not add one", () => {
    expect(paginate("hello there", 1000)).toEqual(["hello there"]);
    expect(paginate("", 1000)).toEqual([]);
  });
  test("prefers paragraph breaks over mid-paragraph cuts", () => {
    const para = "a".repeat(500);
    const text = `${para}\n\n${"b".repeat(900)}`;
    const pages = paginate(text, 1000);
    expect(pages[0]).toBe(para); // cut right at the \n\n
  });
});

describe("html → text", () => {
  test("decodeEntities handles named and numeric forms", () => {
    expect(decodeEntities("Tom &amp; Jerry&#39;s &mdash; caf&eacute;s &#x1F600; &nbsp;x"))
      .toBe("Tom & Jerry's — cafés 😀  x");
    expect(decodeEntities("&ldquo;hi&rdquo;&hellip;")).toBe("“hi”…");
  });
  test("stripHtml drops scripts/styles and keeps blocks apart", () => {
    const html = "<html><head><title>T</title><style>b{}</style></head><body>"
      + "<script>var x=1;</script><h1>Chapter</h1><p>One.</p><p>Two &amp; done.</p></body></html>";
    const out = stripHtml(html);
    expect(out).toContain("Chapter");
    expect(out).toContain("One.");
    expect(out).toContain("Two & done.");
    expect(out).not.toContain("var x");
    expect(out).not.toContain("b{}");
    expect(out).not.toContain("<");
  });
});

describe("epub spine", () => {
  const OPF = `<?xml version="1.0"?><package><manifest>
    <item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="Text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="img" href="cover.jpg" media-type="image/jpeg"/>
  </manifest><spine><itemref idref="c2"/><itemref idref="c1"/><itemref idref="img"/></spine></package>`;
  test("follows spine order, skips non-documents", () => {
    expect(pickSpineHrefs(OPF)).toEqual(["Text/ch2.xhtml", "Text/ch1.xhtml"]);
  });
  test("falls back to manifest documents when no spine", () => {
    const noSpine = OPF.replace(/<spine>.*<\/spine>/, "");
    expect(pickSpineHrefs(noSpine)).toEqual(["Text/ch1.xhtml", "Text/ch2.xhtml"]);
  });
});

describe("epubTextFromBase64", () => {
  test("reads a real zip: container.xml → opf → spine in order", async () => {
    const zip = new JSZip();
    zip.file("META-INF/container.xml",
      `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`);
    zip.file("OEBPS/content.opf", `<package><manifest>
      <item id="a" href="Text/c1.xhtml"/><item id="b" href="Text/c2.xhtml"/>
      </manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`);
    zip.file("OEBPS/Text/c1.xhtml", `<html><head><title>One</title></head><body><h1>Chapter One</h1><p>${"alpha text ".repeat(30)}</p></body></html>`);
    zip.file("OEBPS/Text/c2.xhtml", `<html><head><title>Two</title></head><body><h2>Chapter Two</h2><p>${"beta text ".repeat(30)}</p></body></html>`);
    const b64 = await zip.generateAsync({ type: "base64" });
    const text = await epubTextFromBase64(b64);
    expect(text.indexOf("CHAPTER ONE")).toBeLessThan(text.indexOf("CHAPTER TWO"));
    expect(text).toContain("alpha text");
    expect(text).toContain("beta text");
  });
});

describe("search parsers", () => {
  test("parseGutendex keeps only entries with an epub", () => {
    const rows = parseGutendex({ results: [
      { id: 1, title: "Dune", authors: [{ name: "Herbert" }], formats: { "application/epub+zip": "https://x/d.epub" } },
      { id: 2, title: "No epub", formats: { "text/html": "https://x/n.html" } },
    ] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "g:1", source: "Project Gutenberg", url: "https://x/d.epub" });
  });
  test("parseIaSearch reads response.docs", () => {
    const docs = parseIaSearch({ response: { docs: [{ identifier: "dune00herb", title: "Dune" }] } });
    expect(docs).toEqual([{ id: "dune00herb", title: "Dune" }]);
    expect(parseIaSearch(null)).toEqual([]);
  });
  test("pickIaFile prefers epub, falls back to txt, else null", () => {
    expect(pickIaFile({ files: [{ name: "dune_djvu.txt" }, { name: "dune.epub", size: "123456" }] }))
      .toEqual({ name: "dune.epub", size: 123456 });
    expect(pickIaFile({ files: [{ name: "dune_djvu.txt" }] }).name).toBe("dune_djvu.txt");
    expect(pickIaFile({ files: [{ name: "scan.pdf" }] })).toBeNull();
    expect(pickIaFile(null)).toBeNull();
  });
  test("parseApibayEbooks builds magnets and skips seedless rows", () => {
    const rows = parseApibayEbooks([
      { name: "Dune.epub", info_hash: "AbCd1234", seeds: "5", size: "1500000" },
      { name: "Dead", info_hash: "ff00", seeds: "0", size: "1" },
      { name: "None" },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].magnet).toBe("magnet:?xt=urn:btih:abcd1234&dn=Dune.epub");
    expect(rows[0].source).toBe("The Pirate Bay");
    expect(rows[0].sizeText).toContain("MB");
  });
});

describe("sanitizeQuery (library title → search title)", () => {
  test("cuts the ABB author suffix and book numbers", () => {
    expect(sanitizeQuery("Kill Me If You Can Book 1 - Cody Bray")).toBe("Kill Me If You Can");
    expect(sanitizeQuery("Dune Book 1 - Frank Herbert")).toBe("Dune");
  });
  test("drops parentheticals, years and qualifier tails", () => {
    expect(sanitizeQuery("Dune (1965) - Frank Herbert")).toBe("Dune");
    expect(sanitizeQuery("Nineteen Eighty-Four - George Orwell 1949")).toBe("Nineteen Eighty-Four");
    expect(sanitizeQuery("Project Hail Mary: A Novel - Andy Weir")).toBe("Project Hail Mary:");
  });
  test("never strips a title into nothing", () => {
    expect(sanitizeQuery("1984 - George Orwell")).toBe("1984");
    expect(sanitizeQuery("The Road - Cormac McCarthy")).toBe("Road");
    expect(sanitizeQuery("")).toBe("");
  });
});

describe("iaQueryVariants", () => {
  test("exact phrase first, loose words second — no ~ operator anywhere", () => {
    const [phrase, loose] = iaQueryVariants("Dune");
    expect(phrase).toBe('title:("Dune") AND mediatype:(texts)');
    expect(loose).toBe("title:(Dune) AND mediatype:(texts)");
    expect(phrase + loose).not.toContain("~");
  });
});

describe("parseOpenLibrary", () => {
  test("keeps only rows with an archive.org id and a real ebook", () => {
    const rows = parseOpenLibrary({ docs: [
      { title: "Kill Me If You Can", author_name: ["Cody Bray"], ebook_access: "public_dom...", ia: ["killme0000bray", "isbn_x"] },
      { title: "No IA", author_name: ["X"], ebook_access: "borrowable" },
      { title: "No ebook", author_name: ["Y"], ebook_access: "no_ebook", ia: "zz" },
    ] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "o:killme0000bray", ia: "killme0000bray", subtitle: "Cody Bray" });
  });
  test("skips identifiers the IA section already shows", () => {
    const rows = parseOpenLibrary({ docs: [{ title: "Dup", ebook_access: "public", ia: "dup1" }] }, { skipIdentifiers: new Set(["dup1"]) });
    expect(rows).toEqual([]);
  });
});

describe("searchEbooks", () => {
  const impl = (map) => async (url) => {
    for (const [frag, val] of Object.entries(map)) if (url.includes(frag)) return typeof val === "function" ? val(url) : val;
    throw new Error(`unstubbed ${url}`);
  };
  test("merges all four sources with sanitized titles; IA entries need a file", async () => {
    let sawGutendexQuery = "";
    const res = await searchEbooks("Kill Me If You Can Book 1 - Cody Bray", { fetchJsonImpl: impl({
      "gutendex.com": (u) => { sawGutendexQuery = decodeURIComponent(u); return { results: [] }; },
      "advancedsearch.php": { response: { docs: [
        { identifier: "ok1", title: "Kill Me If You Can" },
        { identifier: "borrowed1", title: "Kill Me If You Can (lending)" },
      ] } },
      "metadata/ok1": { files: [{ name: "k.epub", size: "99" }] },
      "metadata/borrowed1": { files: [{ name: "scan.pdf" }] },
      "apibay.org": [{ name: "Kill Me If You Can", info_hash: "aa", seeds: "9", size: "2000000" }],
      "openlibrary.org": { docs: [{ title: "Kill Me, If You Can", author_name: ["Other"], ebook_access: "public_dom...", ia: "olonly1" }] },
      "metadata/olonly1": { files: [{ name: "o.epub", size: "50" }] },
    }) });
    expect(sawGutendexQuery).toContain("Kill Me If You Can"); // no "Book 1", no author
    expect(sawGutendexQuery).not.toContain("Cody");
    expect(res.internetArchive.map((r) => r.key)).toEqual(["a:ok1"]);
    expect(res.openLibrary.map((r) => r.key)).toEqual(["o:olonly1"]);
    expect(res.openLibrary[0].url).toContain("archive.org/download/olonly1/o.epub");
    expect(res.pirateBay).toHaveLength(1);
  });
  test("IA falls back to loose words when the exact phrase finds nothing", async () => {
    let iaCalls = 0;
    await searchEbooks("Dune", { fetchJsonImpl: impl({
      "gutendex.com": { results: [] },
      "apibay.org": [],
      "openlibrary.org": { docs: [] },
      "advancedsearch.php": (u) => {
        iaCalls += 1;
        if (iaCalls === 1) return { response: { docs: [] } }; // phrase: nothing
        return { response: { docs: [{ identifier: "dune00herb", title: "Dune" }] } }; // loose: hit
      },
      "metadata/dune00herb": { files: [{ name: "dune.epub", size: "10" }] },
    }) });
    expect(iaCalls).toBe(2);
  });
  test("IA error bodies (HTTP 200 + error json) do not sink the search", async () => {
    const res = await searchEbooks("Dune", { fetchJsonImpl: impl({
      "gutendex.com": { results: [] },
      "apibay.org": [],
      "openlibrary.org": { docs: [] },
      "advancedsearch.php": { error: "a reserved character appears at an unexpected position" },
    }) });
    expect(res.internetArchive).toEqual([]);
  });
  test("one source down does not sink the others", async () => {
    const res = await searchEbooks("dune", { fetchJsonImpl: impl({
      "gutendex.com": null,
      "advancedsearch.php": { response: { docs: [] } },
      "apibay.org": [],
      "openlibrary.org": null,
    }) });
    expect(res).toMatchObject({ gutenberg: [], internetArchive: [], openLibrary: [], pirateBay: [] });
  });
  test("empty query returns empty sections without fetching", async () => {
    let fetched = 0;
    const res = await searchEbooks("  ", { fetchJsonImpl: async () => { fetched += 1; return {}; } });
    expect(fetched).toBe(0);
    expect(res.gutenberg).toEqual([]);
  });
});

describe("browser search links (login-walled sources)", () => {
  test("Z-Library + Anna's Archive get the sanitized title", () => {
    const links = browserSearchLinks("Kill Me If You Can Book 1 - Cody Bray");
    expect(links).toHaveLength(2);
    expect(links[0]).toEqual({ name: "Z-Library", url: "https://z-library.sk/search/Kill%20Me%20If%20You%20Can" });
    expect(links[1].url).toBe("https://annas-archive.org/search?q=Kill%20Me%20If%20You%20Can");
  });
  test("empty title gives no links", () => {
    expect(browserSearchLinks("")).toEqual([]);
  });
});

describe("importEbookFile", () => {
  const FileSystem = require("expo-file-system/legacy");
  test("copies an epub into the book's folder", async () => {
    FileSystem.copyAsync.mockClear();
    const name = await importEbookFile("bk1", "file:///cache/Kill%20Me.epub".replace("%20", " "), "Kill Me If You Can - Cody Bray.epub");
    expect(name).toBe("Kill Me If You Can - Cody Bray.epub");
    const to = FileSystem.copyAsync.mock.calls[0][0].to;
    expect(to.startsWith("file:///data/docs/ebooks/")).toBe(true);
    expect(to.endsWith("/Kill Me If You Can - Cody Bray.epub")).toBe(true);
  });
  test("rejects files that are not ebooks", async () => {
    await expect(importEbookFile("bk1", "file:///x/photo.jpg", "photo.jpg")).rejects.toThrow(/epub/);
  });
});

describe("ebook storage paths", () => {
  test("book id maps to a stable filesystem-safe folder", () => {
    const a = ebookDirFor("magnet:?xt=urn:btih:abcd&dn=Some Book/epub");
    const b = ebookDirFor("magnet:?xt=urn:btih:abcd&dn=Some Book/epub");
    expect(a).toBe(b);
    expect(a.startsWith("file:///data/docs/ebooks/")).toBe(true);
    expect(a).toMatch(/^[A-Za-z0-9:/_.-]+$/); // no ?=& or unicode on the path
    expect(ebookDirFor("other")).not.toBe(a);
  });

  test("long ABB/TorBox ids get short hash folders (Android 255-byte cap)", () => {
    const longId = "tbab:" + "eyJqaWQiOiJtbWN3NGRlZC00NGY4LTQ1ZTgtYmY2MmU0MTczNzFkZEYyNmYmG44".repeat(12); // ~560 chars
    const dir = ebookDirFor(longId);
    const folder = dir.replace("file:///data/docs/ebooks/", "").replace(/\/$/, "");
    expect(folder.length).toBeLessThanOrEqual(20);
    expect(folder.startsWith("x")).toBe(true);
    expect(ebookDirFor(longId)).toBe(dir); // deterministic
    expect(ebookDirFor(longId + "x")).not.toBe(dir); // id-sensitive
    expect(ebookDirFor("short-id")).toContain("/ebooks/c2hvcnQtaWQ/".replace(/\/$/, "")); // short ids stay readable
  });
});

describe("smart sync — learned anchors", () => {
  test("falls back to proportional with <2 anchors", () => {
    expect(pageForAnchoredPosition([], 50, 100, 10)).toBe(5);
    expect(Math.round(positionForAnchoredPage([], 5, 10, 100))).toBe(55);
  });
  test("anchors bend the map both ways", () => {
    const a = [{ pos: 1000, page: 10 }, { pos: 2000, page: 20 }];
    expect(pageForAnchoredPosition(a, 1000, 9999, 100)).toBe(10);
    expect(pageForAnchoredPosition(a, 1500, 9999, 100)).toBe(15);
    expect(pageForAnchoredPosition(a, 2000, 9999, 100)).toBe(20);
    expect(positionForAnchoredPage(a, 15, 100, 9999)).toBeCloseTo(1500, 3);
  });

  it("never clamps: mid-book anchors keep pages advancing at the ends", () => {
    // The "stuck on one page" bug: listening outside the learned range moved
    // ~1 page per 500 s. Now the ends are implied (0→first, last→end) so the
    // map is monotone across the whole book.
    const a = [{ pos: 1200, page: 12 }, { pos: 2400, page: 26 }];
    expect(pageForAnchoredPosition(a, 0, 7200, 774)).toBe(0);
    expect(pageForAnchoredPosition(a, 600, 7200, 774)).toBeCloseTo(Math.floor((600 / 1200) * 12), 0); // proportional to first anchor
    expect(pageForAnchoredPosition(a, 1200, 7200, 774)).toBe(12);
    expect(pageForAnchoredPosition(a, 1800, 7200, 774)).toBe(19);
    expect(pageForAnchoredPosition(a, 4800, 7200, 774)).toBeCloseTo(Math.floor(26 + (2400 / 4800) * (773 - 26)), 0);
    expect(pageForAnchoredPosition(a, 7200, 7200, 774)).toBe(773);
    let prev = -1;
    for (let pos = 0; pos <= 7200; pos += 60) {
      const p = pageForAnchoredPosition(a, pos, 7200, 774);
      expect(p).toBeGreaterThanOrEqual(prev); // monotone
      prev = p;
    }
    expect(prev).toBe(773); // reached the last page by the end
    // Reverse direction mirrors it.
    expect(positionForAnchoredPage(a, 0, 774, 7200)).toBe(0);
    expect(positionForAnchoredPage(a, 773, 774, 7200)).toBe(7200);
  });
  test("normalizeAnchors sorts, drops junk and keeps only monotone pages", () => {
    const n = normalizeAnchors([
      { pos: 200, page: 5 }, { pos: 100, page: 9 }, { pos: 300, page: 7 }, { pos: -1, page: 1 }, { pos: 400 },
    ]);
    // sorted → (100,9) (200,5) (300,7); pages must rise with time, so only (100,9) survives
    expect(n).toEqual([{ pos: 100, page: 9 }]);
  });
  test("addAnchor dedups near-identical turns and thins long lists", () => {
    let a = [];
    a = addAnchor(a, 100, 5);
    a = addAnchor(a, 110, 6); // near-duplicate of (100,5)
    expect(a).toEqual([{ pos: 100, page: 5 }]);
    a = addAnchor(a, 5000, 50);
    expect(a).toHaveLength(2);
    for (let i = 0; i < 40; i++) a = addAnchor(a, 6000 + i * 60, 60 + i);
    expect(a.length).toBeLessThanOrEqual(12);
    expect(a[a.length - 1]).toEqual({ pos: 6000 + 39 * 60, page: 60 + 39 });
  });
  test("anchors round-trip through sync.json", async () => {
    const FileSystem = require("expo-file-system/legacy");
    FileSystem.writeAsStringAsync.mockClear();
    await saveEbookAnchors("bk1", [{ pos: 1, page: 2 }]);
    const saved = FileSystem.writeAsStringAsync.mock.calls[0][1];
    expect(FileSystem.writeAsStringAsync.mock.calls[0][0]).toContain("sync.json");
    expect(JSON.parse(saved)).toEqual([{ pos: 1, page: 2 }]);
    FileSystem.readAsStringAsync.mockResolvedValueOnce(saved);
    expect(await loadEbookAnchors("bk1")).toEqual([{ pos: 1, page: 2 }]);
  });
});

describe("smart sync — chapters", () => {
  test("chapter pages come from headings when present", () => {
    const pages = ["FRONT\nx", "CHAPTER 1\nOnce upon", "middle", "CHAPTER 2\nThen"];
    const chs = chaptersWithPages(pages, [
      { title: "Front", offset: 0 },
      { title: "Chapter 1", offset: 10 },
      { title: "Chapter 2", offset: 200 },
    ]);
    expect(chs.map((c) => c.page)).toEqual([0, 1, 3]);
    expect(chapterForPage(chs, 2)).toBe("Chapter 1");
    expect(chapterForPage(chs, 99)).toBe("Chapter 2");
  });
  test("missing headings fall back to offset estimates", () => {
    const pages = ["a", "b", "c", "d"];
    const chs = chaptersWithPages(pages, [{ title: "Start", offset: 0 }, { title: "Later", offset: 900 }]);
    expect(chs[1].page).toBeGreaterThan(0);
    expect(chs[1].page).toBeLessThan(pages.length);
  });
  test("epubFromBase64 takes chapter titles from toc.ncx", async () => {
    const JSZip = require("jszip");
    const zip = new JSZip();
    zip.file("mimetype", "application/epub+zip");
    zip.file("META-INF/container.xml",
      '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>');
    zip.file("OEBPS/content.opf",
      '<?xml version="1.0"?><package><manifest><item id="c1" href="c1.xhtml"/><item id="c2" href="c2.xhtml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>');
    zip.file("OEBPS/toc.ncx",
      `<ncx><navMap>
        <navPoint id="n1"><playOrder>1</playOrder><text>Chapter One</text><content src="c1.xhtml#x"/></navPoint>
        <navPoint id="n2"><playOrder>2</playOrder><text>Chapter Two</text><content src="c2.xhtml"/></navPoint>
      </navMap></ncx>`);
    zip.file("OEBPS/c1.xhtml", `<html><body><h1>CH ONE</h1><p>${"alpha ".repeat(30)}</p></body></html>`);
    zip.file("OEBPS/c2.xhtml", `<html><body><h1>CH TWO</h1><p>${"bravo ".repeat(30)}</p></body></html>`);
    const b64 = await zip.generateAsync({ type: "base64" });
    const { text, chapters } = await epubFromBase64(b64);
    expect(chapters.map((c) => c.title)).toEqual(["Chapter One", "Chapter Two"]);
    expect(chapters[0].offset).toBe(0);
    expect(chapters[1].offset).toBeGreaterThan(chapters[0].offset);
    expect(text.toLowerCase()).toContain("alpha");
    expect(text.toLowerCase()).toContain("bravo");
  });
});
