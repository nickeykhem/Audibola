// "Read along" ebooks (4.9.0). When you fall asleep listening, you can flip
// the current book into its ebook: pages sync PROPORTIONALLY to the audio
// (same % through the work — as exact as two media of one book get without
// EPUB media overlays), and turning a page moves the audio tracking too.
// No ebook yet? searchEbooks() asks Project Gutenberg (Gutendex), the
// Internet Archive, and The Pirate Bay (apibay cat 102 = eBooks); PB files
// come through TorBox like audio does. Files live under
// <documentDirectory>ebooks/<b64url(bookId)>/ — never in sync (files never
// cross devices, same rule as audio downloads).
import JSZip from "jszip";
import * as FileSystem from "expo-file-system/legacy";
import { bytesToB64url, utf8Bytes } from "./solo/b64";
import { fetchJson } from "./solo/transport";
import { ebookFile } from "./solo/torbox";
import { getTorboxKey } from "./solo/settings";

// MARK: search (pure parsers exported for tests)

export function parseGutendex(json) {
  const rows = (json && json.results) || [];
  const out = [];
  for (const r of rows.slice(0, 8)) {
    const epub = r.formats && r.formats["application/epub+zip"];
    if (!r.title || !epub) continue;
    out.push({
      key: `g:${r.id}`,
      title: r.title,
      subtitle: (r.authors || []).map((a) => a.name).join(", ") || "Project Gutenberg",
      source: "Project Gutenberg",
      url: epub,
      magnet: null,
      sizeText: null,
    });
  }
  return out;
}

export function parseIaSearch(json) {
  const docs = (json && json.response && json.response.docs) || [];
  return docs.slice(0, 10).map((d) => ({ id: d.identifier, title: d.title || d.identifier }));
}

// IA metadata files list → the .epub (preferred) or .txt file name.
export function pickIaFile(metaJson) {
  const files = (metaJson && metaJson.files) || [];
  let epub = null;
  let epubSize = 0;
  let txt = null;
  for (const f of files) {
    const n = String(f.name || "").toLowerCase();
    if (n.endsWith(".epub") && !epub) { epub = f.name; epubSize = Number(f.size) || 0; }
    if (n.endsWith(".txt") && !txt) txt = f.name;
  }
  const name = epub || txt;
  if (!name) return null;
  return { name, size: epub ? epubSize : 0 };
}

// apibay JSON rows → ebook hits (same category the phone audio search uses
// is literally the eBooks category: 102).
export function parseApibayEbooks(json) {
  const rows = Array.isArray(json) ? json : [];
  const out = [];
  for (const r of rows) {
    if (!r || !r.name || r.name === "None" || !r.info_hash) continue;
    if (Number(r.seeds) < 1) continue;
    const dn = encodeURIComponent(r.name);
    out.push({
      key: `p:${String(r.info_hash).toLowerCase()}`,
      title: r.name,
      subtitle: `seeders ${r.seeds}`,
      source: "The Pirate Bay",
      url: null,
      magnet: `magnet:?xt=urn:btih:${String(r.info_hash).toLowerCase()}&dn=${dn}`,
      sizeText: formatBytes(Number(r.size) || 0),
    });
    if (out.length >= 8) break;
  }
  return out;
}

// "Find eBook" query hygiene: library titles arrive as
// "Kill Me If You Can Book 1 - Cody Bray" (ABB format). Every source wants
// just the book title: cut the author suffix, series/book markers,
// parentheticals, a trailing year, and library-style qualifiers.
export function sanitizeQuery(raw) {
  const steps = [
    (s) => s.split(/\s+-\s+/)[0], // "Title - Author" → Title
    (s) => s.replace(/\((?:[^()]*)\)/g, " "), // drop (whatever)
    (s) => s.replace(/\[(?:[^\]]*)\]/g, " "), // drop [whatever]
    (s) => s.replace(/\b(?:book|part|vol|volume|cd)\s+[\ivx0-9]+\b/gi, " "),
    (s) => s.replace(/\b(?:a|the)?\s*(novel|memoir|autobiography|biography|audiobook)s?\b\s*$/i, " "),
    (s) => s.replace(/\b(?:1[5-9]\d{2}|20\d{2})\b\s*$/g, " "), // trailing year
    (s) => s.replace(/["'“”]+/g, " "),
    (s) => (s.length > 3 ? s.replace(/^(?:a|the)\s+/i, "").trim() : s),
  ];
  let s = String(raw || "").trim();
  for (const step of steps) {
    const next = step(s).replace(/\s+/g, " ").replace(/\s+([:,.!?;])/g, "$1").trim();
    if (next) s = next; // never strip a title into nothing (e.g. "1984")
  }
  return s;
}

// IA search variants, best first: exact phrase, then loose words.
// (The ~ fuzzy operator is NOT valid here — it 400s with
// "reserved character appears at an unexpected position".)
export function iaQueryVariants(title) {
  const t = String(title || "").trim();
  if (!t) return [];
  return [`title:("${t}") AND mediatype:(texts)`, `title:(${t}) AND mediatype:(texts)`];
}

// Open Library rows → only books with an archive.org id are usable
// (that's where the downloadable epub/txt actually lives).
export function parseOpenLibrary(json, { skipIdentifiers = new Set() } = {}) {
  const docs = (json && json.docs) || [];
  const out = [];
  for (const d of docs) {
    // OL's `ia` is sometimes a single id, sometimes a list of them.
    const iaId = Array.isArray(d.ia) ? d.ia.find((x) => typeof x === "string") : d.ia;
    if (!iaId || typeof iaId !== "string" || skipIdentifiers.has(iaId)) continue;
    if (d.ebook_access === "no_ebook" || d.ebook_access === "unavailable") continue;
    out.push({
      key: `o:${iaId}`,
      title: d.title || iaId,
      subtitle: (d.author_name || []).slice(0, 1).join("") || "Open Library",
      source: "Open Library",
      url: null, // resolved to an archive.org file below
      magnet: null,
      sizeText: d.ebook_access === "borrowable" ? "borrowable scan" : null,
      ia: iaId,
    });
    if (out.length >= 6) break;
  }
  return out;
}

function enc(s) {
  return encodeURIComponent(s);
}

// Resolve an archive.org identifier to a downloadable file hit (or null).
async function iaHit(fetchJsonImpl, id, title, source) {
  const meta = await fetchJsonImpl(`https://archive.org/metadata/${enc(id)}`, { timeoutMs: 12000 });
  const pick = pickIaFile(meta);
  if (!pick) return null;
  return {
    key: source === "Internet Archive" ? `a:${id}` : `o:${id}`,
    title: title || id,
    subtitle: source === "Internet Archive" ? `archive.org/${id}` : `via archive.org/${id}`,
    source,
    url: `https://archive.org/download/${enc(id)}/${encodeURIComponent(pick.name)}`,
    magnet: null,
    sizeText: pick.size ? formatBytes(pick.size) : null,
  };
}

// All sources; each fails soft (its own section just stays empty).
export async function searchEbooks(query, { fetchJsonImpl = fetchJson } = {}) {
  const empty = { gutenberg: [], internetArchive: [], openLibrary: [], pirateBay: [] };
  const q = sanitizeQuery(query);
  if (!q) return empty;

  const [gx, pb, olDocs] = await Promise.all([
    fetchJsonImpl(`https://gutendex.com/books?search=${enc(q)}`, { timeoutMs: 15000 }).catch(() => null),
    fetchJsonImpl(`https://apibay.org/q.php?q=${enc(q)}&cat=102`, { timeoutMs: 15000 }).catch(() => null),
    fetchJsonImpl(
      `https://openlibrary.org/search.json?q=${enc(q)}&limit=8&fields=title,author_name,ebook_access,ia`,
      { timeoutMs: 15000 },
    ).catch(() => null),
  ]);

  // Internet Archive: exact phrase first; fall back to loose words when the
  // phrase finds nothing (and never send the invalid ~ form).
  let iaDocs = [];
  for (const qv of iaQueryVariants(q)) {
    try {
      const json = await fetchJsonImpl(
        `https://archive.org/advancedsearch.php?q=${enc(qv)}&fl%5B%5D=identifier&fl%5B%5D=title&rows=10&page=1&output=json`,
        { timeoutMs: 15000 },
      );
      iaDocs = parseIaSearch(json);
      if (iaDocs.length) break;
    } catch {
      // variant failed; try the next
    }
  }

  // One metadata request per candidate to confirm a real downloadable file
  // (lending-only items have no file and drop out). Sequential to stay polite.
  const ia = [];
  for (const d of iaDocs) {
    try {
      const hit = await iaHit(fetchJsonImpl, d.id, d.title, "Internet Archive");
      if (hit) ia.push(hit);
    } catch {
      // metadata failed — skip this candidate
    }
    if (ia.length >= 6) break;
  }

  // Open Library: author-tuned matches; files live on archive.org, so reuse
  // the same resolution and drop anything the IA section already shows.
  const seenIa = new Set(ia.map((h) => h.key.slice(2)));
  const openLibrary = [];
  for (const d of parseOpenLibrary(olDocs, { skipIdentifiers: seenIa })) {
    try {
      const hit = await iaHit(fetchJsonImpl, d.ia, d.title, "Open Library");
      if (hit) openLibrary.push(hit);
    } catch {
      // metadata failed — skip
    }
    if (openLibrary.length >= 4) break;
  }

  let gutenberg = [];
  try { gutenberg = parseGutendex(gx); } catch { gutenberg = []; }
  let pirateBay = [];
  try { pirateBay = parseApibayEbooks(pb); } catch { pirateBay = []; }
  return { gutenberg, internetArchive: ia, openLibrary, pirateBay };
}

// Sources we can't fetch in-app (login/JS walls): tap a row, the phone's
// BROWSER opens the search — the user's Z-Library login lives there, and
// downloads land in the browser's Downloads folder for Import below.
export function browserSearchLinks(query) {
  const q = sanitizeQuery(query);
  if (!q) return [];
  const e = encodeURIComponent(q);
  return [
    { name: "Z-Library", url: `https://z-library.sk/search/${e}` },
    { name: "Anna's Archive", url: `https://annas-archive.org/search?q=${e}` },
  ];
}

// Import an ebook the user downloaded in the browser (DocumentPicker hands
// us a copied file:// uri). Replaces whatever ebook the book had before.
// Returns the stored file name.
export async function importEbookFile(bookId, fileUri, fileName) {
  const name = String(fileName || "book.epub").split("/").pop().replace(/[\\]/g, "_");
  const ext = (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "").toLowerCase();
  if (!["epub", "txt", "pdf"].includes(ext)) throw new Error("Pick an epub, txt or pdf file.");
  await deleteEbook(bookId);
  const dir = ebookDirFor(bookId);
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  await FileSystem.copyAsync({ from: fileUri, to: dir + name });
  return name;
}

// MARK: storage

// Small stable hash so long book ids get short, deterministic folder names.
function fnv1a32Hex(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function ebookDirFor(bookId) {
  const key = bytesToB64url(utf8Bytes(String(bookId))).replace(/=/g, "");
  // ABB/TorBox book ids are themselves long base64 blobs; base64-ing them
  // again made ~700-char folder names, which Android (255-byte file names)
  // rejects with "Location … is not valid". Hash anything long — short ids
  // keep their readable form.
  if (key.length <= 120) {
    return `${FileSystem.documentDirectory}ebooks/${key}/`;
  }
  return `${FileSystem.documentDirectory}ebooks/x${key.slice(0, 4)}${fnv1a32Hex(key)}/`;
}

// The reading file for a book (epub beats txt beats pdf).
export async function getEbookFile(bookId) {
  const dir = ebookDirFor(bookId);
  try {
    const names = await FileSystem.readDirectoryAsync(dir);
    for (const ext of [".epub", ".txt", ".pdf"]) {
      const n = names.find((x) => x.toLowerCase().endsWith(ext));
      if (n) return { uri: dir + n, name: n, ext: ext.slice(1) };
    }
  } catch {
    // dir missing
  }
  return null;
}

export async function deleteEbook(bookId) {
  try {
    await FileSystem.deleteAsync(ebookDirFor(bookId), { idempotent: true });
  } catch {
    // nothing to delete
  }
}

// Download an ebook hit into the book's folder. Direct URLs (Gutenberg, IA)
// stream straight; Pirate Bay magnets resolve through TorBox first.
// Returns the saved file name. onProgress(frac) for UI.
export async function downloadEbook(hit, bookId, { onProgress } = {}) {
  const dir = ebookDirFor(bookId);
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  let url = hit.url;
  let filename = decodeURIComponent(String(url || hit.title).split("/").pop() || "book.epub");
  if (hit.magnet) {
    const apiKey = await getTorboxKey();
    if (!apiKey) throw new Error("Set your TorBox key first (Settings).");
    const f = await ebookFile(apiKey, hit.magnet);
    url = f.url;
    filename = f.filename;
    if (onProgress) onProgress({ phase: "torbox" });
  }
  filename = filename.replace(/[\/\\]/g, "_");
  const dest = dir + filename;
  try { await FileSystem.deleteAsync(dest, { idempotent: true }); } catch {}
  const result = await FileSystem.downloadAsync(url, dest);
  if (!result || result.status !== 200) {
    throw new Error(`Download failed (HTTP ${result ? result.status : "?"}).`);
  }
  if (onProgress) onProgress({ phase: "done", frac: 1 });
  return filename;
}

// MARK: parsing (epub/txt → pages)

// Strip tags from an XHTML chapter body; block-closing tags become breaks.
export function stripHtml(html) {
  let s = String(html || "");
  s = s.replace(/<head[\s\S]*?<\/head>/i, "");
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(p|div|h[1-6]|li|blockquote|section)>/gi, "\n\n");
  s = s.replace(/<[^>]+>/g, "");
  s = decodeEntities(s);
  s = s.replace(/[ \t]+/g, " ");
  s = s.replace(/\n{3,}/g, "\n\n");
  return s.trim();
}

export function decodeEntities(s) {
  let out = String(s || "");
  const named = {
    "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'",
    "&nbsp;": " ", "&mdash;": "—", "&ndash;": "–", "&hellip;": "…",
    "&rsquo;": "’", "&lsquo;": "‘", "&ldquo;": "“", "&rdquo;": "”",
    "&eacute;": "é", "&egrave;": "è", "&ecirc;": "ê", "&agrave;": "à",
    "&auml;": "ä", "&ouml;": "ö", "&uuml;": "ü", "&szlig;": "ß",
    "&ccedil;": "ç", "&ntilde;": "ñ", "&iacute;": "í", "&ucirc;": "û",
  };
  for (const [k, v] of Object.entries(named)) out = out.split(k).join(v);
  out = out.replace(/&#(x?)([0-9a-fA-F]+);/g, (_, hex, digits) => {
    const code = parseInt(digits, hex === "x" ? 16 : 10);
    try { return String.fromCodePoint(code); } catch { return ""; }
  });
  return out;
}

// OPF text → spine hrefs (manifest id → href, itemrefs in order).
export function pickSpineHrefs(opfXml) {
  const manifest = {};
  for (const tag of String(opfXml).match(/<item\b[^>]*>/gi) || []) {
    const id = (tag.match(/id="([^"]+)"/) || [])[1];
    const href = (tag.match(/href="([^"]+)"/) || [])[1];
    if (id && href) manifest[id] = href;
  }
  const hrefs = [];
  for (const tag of String(opfXml).match(/<itemref\b[^>]*>/gi) || []) {
    const idref = (tag.match(/idref="([^"]+)"/) || [])[1];
    if (idref && manifest[idref] && /\.(x?html?)$/i.test(manifest[idref])) hrefs.push(manifest[idref]);
  }
  if (!hrefs.length) {
    for (const h of Object.values(manifest)) {
      if (/\.(x?html?)$/i.test(h)) hrefs.push(h);
    }
  }
  return hrefs;
}

// EPUB base64 string → plain text (spine order, chapter headings kept).
export async function epubTextFromBase64(b64) {
  const zip = await JSZip.loadAsync(b64, { base64: true });
  // container.xml points at the OPF; fall back to any .opf.
  let opfPath = null;
  const container = zip.file("META-INF/container.xml");
  if (container) {
    const xml = await container.async("string");
    opfPath = (xml.match(/<full-path>([^<]+)<\/full-path>/) || [])[1] || null;
  }
  if (!opfPath) {
    let found = null;
    zip.forEach((p) => { if (!found && p.toLowerCase().endsWith(".opf")) found = p; });
    opfPath = found;
  }
  if (!opfPath) throw new Error("No OPF in epub");
  const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/")) : "";
  const opf = await zip.file(opfPath).async("string");
  const hrefs = pickSpineHrefs(opf);

  let book = "";
  for (const href of hrefs) {
    // Chapters live relative to the OPF folder; normalize ../ and ./ segments.
    const joined = (opfDir ? `${opfDir}/${href}` : href).split("/");
    const stack = [];
    for (const part of joined) {
      if (part === "..") stack.pop();
      else if (part !== "." && part !== "") stack.push(part);
    }
    const f = zip.file(stack.join("/"));
    if (!f) continue;
    const html = await f.async("string");
    const hMatch = html.match(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/i);
    const tMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
    const rawHeading = (hMatch && hMatch[1]) || (tMatch && tMatch[1]) || "";
    const heading = decodeEntities(rawHeading.replace(/<[^>]+>/g, "")).trim();
    const body = stripHtml(html);
    if (body.length <= 40) continue;
    if (heading && heading.length < 90) book += `\n\n${heading.toUpperCase()}\n\n`;
    book += body;
  }
  if (book.length <= 200) throw new Error("epub had no readable text");
  return book;
}

// Word-boundary pagination; returns array of page strings.
export function paginate(text, per = 1400) {
  const pages = [];
  const src = String(text || "");
  let i = 0;
  while (i < src.length) {
    if (src.length - i <= per) {
      const tail = src.slice(i).trim();
      if (tail) pages.push(tail);
      break;
    }
    let cut = i + per;
    // Prefer a paragraph end in the last half of the page, else a word end.
    const nl = src.lastIndexOf("\n", i + per);
    const sp = src.lastIndexOf(" ", i + per);
    if (nl > i + per / 2) cut = nl + 1;
    else if (sp > i + per * 0.75) cut = sp + 1;
    else { while (cut < src.length && src[cut] !== " " && src[cut] !== "\n") cut += 1; }
    const chunk = src.slice(i, cut).trim();
    if (chunk) pages.push(chunk);
    i = cut;
  }
  return pages;
}

// Load + parse a book's ebook into pages. Returns null when no ebook exists.
export async function readEbookPages(bookId) {
  const file = await getEbookFile(bookId);
  if (!file) return null;
  if (file.ext === "epub") {
    const b64 = await FileSystem.readAsStringAsync(file.uri, { encoding: FileSystem.EncodingType.Base64 });
    return paginate(await epubTextFromBase64(b64));
  }
  if (file.ext === "txt") {
    return paginate(await FileSystem.readAsStringAsync(file.uri));
  }
  return null; // pdf: not rendered in-app on the phone yet
}

// MARK: sync math (proportional, same on Mac)

// The page the audio is on right now.
export function pageForPosition(position, duration, pageCount) {
  if (!(duration > 0) || pageCount <= 0) return 0;
  const f = Math.min(1, Math.max(0, position / duration));
  return Math.min(pageCount - 1, Math.floor(f * pageCount));
}

// Where the audio should sit for a page (mid-page).
export function positionForPage(page, pageCount, duration) {
  if (!(duration > 0) || pageCount <= 0) return 0;
  return ((page + 0.5) / pageCount) * duration;
}

function formatBytes(n) {
  if (!n || n <= 0) return null;
  const units = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
