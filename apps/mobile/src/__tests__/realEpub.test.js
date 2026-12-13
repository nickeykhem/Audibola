/* global test, expect */
import fs from "fs";
import { epubFromBase64, paginate, chaptersWithPages, chapterForPage } from "../ebooks";

const REAL = "/Users/nickey/.hermes/attachments/Kill Me If You Can A LitRPG Adventure (Cody Bray) (z-library.sk, 1lib.sk, z-lib.sk).epub";

const HAVE = fs.existsSync(REAL);
(HAVE ? test : test.skip)("real z-library epub: chapters + heading pages", async () => {
  const b64 = fs.readFileSync(REAL).toString("base64");
  const { text, chapters } = await epubFromBase64(b64);
  const pages = paginate(text);
  const chs = chaptersWithPages(pages, chapters);
  const norm = (x) => String(x).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const found = chs.filter((c) => {
    const lines = String(pages[c.page] || "").split("\n").map(norm).filter((l) => l.length > 1);
    const t = norm(c.title).slice(0, 60);
    const variants = [t, t.replace(/^\d+/, "")].filter((v) => v.length > 1);
    return lines.some((l) => variants.some((v) => l.startsWith(v)));
  });
  console.log("chapters:", chs.length, "| heading-anchored:", found.length, "| pages:", pages.length);
  console.log("sample:", chs.slice(1, 4).map((c) => `${c.title}@p${c.page}`).join("  "));
  expect(chs.length).toBeGreaterThan(10);
  expect(found.length).toBeGreaterThan(chs.length * 0.8);
  expect(chapterForPage(chs, pages.length - 1)).toMatch(/chapter/i);
  // chapter pages must be strictly increasing (sanity)
  for (let i = 1; i < chs.length; i++) expect(chs[i].page).toBeGreaterThan(chs[i - 1].page);
}, 60000);
