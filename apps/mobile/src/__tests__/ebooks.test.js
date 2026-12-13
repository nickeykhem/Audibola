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
  downloadAsync: jest.fn(async () => ({ status: 200 })),
}));
jest.mock("../solo/settings", () => ({ getTorboxKey: jest.fn(async () => "k") }));

import JSZip from "jszip";
import {
  stripHtml, decodeEntities, pickSpineHrefs, paginate,
  pageForPosition, positionForPage, ebookDirFor,
  parseGutendex, parseIaSearch, pickIaFile, parseApibayEbooks,
  searchEbooks, epubTextFromBase64,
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

describe("searchEbooks", () => {
  const impl = (map) => async (url) => {
    for (const [frag, val] of Object.entries(map)) if (url.includes(frag)) return typeof val === "function" ? val(url) : val;
    throw new Error(`unstubbed ${url}`);
  };
  test("merges three sources; IA entries survive only with a file", async () => {
    const res = await searchEbooks("dune herbert", { fetchJsonImpl: impl({
      "gutendex.com": { results: [{ id: 9, title: "Dune", formats: { "application/epub+zip": "https://g/d.epub" } }] },
      "advancedsearch.php": { response: { docs: [
        { identifier: "dune_ok", title: "Dune" },
        { identifier: "dune_borrowed", title: "Dune (lending)" },
      ] } },
      "metadata/dune_ok": { files: [{ name: "dune.epub", size: "99" }] },
      "metadata/dune_borrowed": { files: [{ name: "scan.pdf" }] },
      "apibay.org": [{ name: "Dune (1984)", info_hash: "aa", seeds: "9", size: "2000000" }],
    }) });
    expect(res.gutenberg).toHaveLength(1);
    expect(res.internetArchive.map((r) => r.key)).toEqual(["a:dune_ok"]);
    expect(res.internetArchive[0].url).toContain("archive.org/download/dune_ok/dune.epub");
    expect(res.pirateBay).toHaveLength(1);
  });
  test("one source down does not sink the others", async () => {
    const res = await searchEbooks("dune", { fetchJsonImpl: impl({
      "gutendex.com": null,
      "advancedsearch.php": { response: { docs: [] } },
      "apibay.org": [],
    }) });
    expect(res).toMatchObject({ gutenberg: [], internetArchive: [], pirateBay: [] });
  });
  test("empty query returns empty sections without fetching", async () => {
    let fetched = 0;
    const res = await searchEbooks("  ", { fetchJsonImpl: async () => { fetched += 1; return {}; } });
    expect(fetched).toBe(0);
    expect(res.gutenberg).toEqual([]);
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
});
