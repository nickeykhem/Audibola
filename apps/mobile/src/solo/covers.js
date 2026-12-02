// src/solo/covers.js — cover art + author + synopsis lookups, on-device.
// Port of metadata.js: iTunes (best, fast) → Google Books / Open Library.
// Never blocks past its budget; misses are cached briefly, hits for a day.
import { TTLCache, pLimit, withTimeout } from "./cache";
import { fetchJson } from "./transport";

const metaCache = new TTLCache(24 * 60 * 60 * 1000, 5000);
const detailsCache = new TTLCache(24 * 60 * 60 * 1000, 2000);
const limitMeta = pLimit(6);

const NOISE = new RegExp(
  ["unabridged", "abridged", "audio ?books?", "audible",
    "mp3", "m4b", "m4a", "flac", "aac", "ogg", "opus", "wav", "vbr", "cbr",
    "\\d+\\s?kbps", "\\d+\\s?khz", "retail", "complete", "fully chaptered"].join("|"),
  "gi"
);

export function parseNameParts(raw) {
  let s = String(raw || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\{[^}]*\}/g, " ");
  s = s.replace(/narrated by.*$/i, " ").replace(NOISE, " ");
  s = s.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  const parts = s.split(/\s+[-–—:]\s+/).map((x) => x.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return { title: parts[0], author: parts.slice(1).join(" ").trim() || null };
  }
  return { title: s, author: null };
}

function upscaleItunes(url) {
  if (!url) return null;
  return url.replace(/\/\d+x\d+bb?\.(jpg|png|jpeg)/i, "/600x600bb.$1");
}

async function fromItunes(title, author) {
  const term = [title, author].filter(Boolean).join(" ");
  const j = await fetchJson("https://itunes.apple.com/search?media=audiobook&limit=1&term=" + encodeURIComponent(term));
  const d = j && j.results && j.results[0];
  const poster = d && upscaleItunes(d.artworkUrl100 || d.artworkUrl60);
  if (!poster) return null;
  return { poster, author: (d && d.artistName) || author || null };
}

async function fromGoogleBooks(title, author) {
  const q = [title, author ? `inauthor:${author}` : ""].filter(Boolean).join("+");
  const j = await fetchJson("https://www.googleapis.com/books/v1/volumes?maxResults=1&country=US&q=" + encodeURIComponent(q));
  const v = j && j.items && j.items[0] && j.items[0].volumeInfo;
  let img = v && v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail);
  if (!img) return null;
  img = img.replace(/^http:/, "https:").replace(/&edge=curl/, "");
  return { poster: img, author: (v.authors && v.authors[0]) || author || null };
}

async function fromOpenLibrary(title, author) {
  const q = [title, author].filter(Boolean).join(" ");
  const j = await fetchJson(
    "https://openlibrary.org/search.json?limit=1&fields=title,author_name,cover_i&q=" + encodeURIComponent(q),
    { headers: { "User-Agent": "bustaudio-app" } }
  );
  const d = j && j.docs && j.docs[0];
  if (!d || !d.cover_i) return null;
  return {
    poster: `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`,
    author: (d.author_name && d.author_name[0]) || author || null,
  };
}

function tryProvider(run, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false }), ms);
    Promise.resolve()
      .then(run)
      .then(
        (value) => { clearTimeout(timer); resolve({ ok: true, value }); },
        () => { clearTimeout(timer); resolve({ ok: false }); }
      );
  });
}

// { poster, author } — always resolves, never throws.
export async function enrich(raw) {
  const name = String(raw || "").toLowerCase().trim();
  if (!name) return { poster: null, author: null };
  const hit = metaCache.get(name);
  if (hit !== undefined) return hit;

  const { title, author } = parseNameParts(raw);
  let result = { poster: null, author: author || null };
  let failed = false;
  if (title.length >= 2) {
    const it = await tryProvider(() => fromItunes(title, author), 1500);
    if (it.ok && it.value) {
      result = it.value;
    } else {
      const [gb, ol] = await Promise.all([
        tryProvider(() => fromGoogleBooks(title, author), 2000),
        tryProvider(() => fromOpenLibrary(title, author), 2000),
      ]);
      const best = (gb.ok && gb.value) || (ol.ok && ol.value);
      if (best) result = best;
      failed = !best && (!it.ok || !gb.ok || !ol.ok);
    }
  }
  metaCache.set(name, result, failed ? 10 * 60 * 1000 : undefined);
  return result;
}

// ---- details (synopsis / genre / year) ----
const STOPWORDS = new Set(["the", "a", "an", "of", "and", "book", "series", "unabridged", "abridged"]);
function words(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOPWORDS.has(w));
}
function titleOverlap(wanted, candidate) {
  const want = words(wanted);
  if (want.length === 0) return 0;
  const have = new Set(words(candidate));
  return want.filter((w) => have.has(w)).length / want.length;
}
function plainText(html) {
  return decodeHtml(
    String(html || "")
      .replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\/\s*(p|div|li|h\d)\s*>/gi, "\n\n")
      .replace(/<\s*(p|div|li|h\d)(\s[^>]*)?>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
function decodeHtml(s) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

const MAX_DESCRIPTION = 4000;

async function detailsFromItunes(title, author) {
  const term = [title, author].filter(Boolean).join(" ");
  const j = await fetchJson("https://itunes.apple.com/search?media=audiobook&limit=5&term=" + encodeURIComponent(term)).catch(() => null);
  if (!j) return null;
  const match = (j.results || []).find((r) => titleOverlap(title, r.collectionName) >= 0.6);
  if (!match || !match.description) return null;
  return {
    description: plainText(match.description).slice(0, MAX_DESCRIPTION),
    genre: match.primaryGenreName || null,
    year: /^\d{4}/.test(match.releaseDate || "") ? Number(match.releaseDate.slice(0, 4)) : null,
    author: match.artistName || author || null,
  };
}

async function detailsFromGoogleBooks(title, author) {
  const q = [title, author ? `inauthor:${author}` : ""].filter(Boolean).join("+");
  const j = await fetchJson("https://www.googleapis.com/books/v1/volumes?maxResults=5&country=US&q=" + encodeURIComponent(q)).catch(() => null);
  if (!j) return null;
  const v = (j.items || [])
    .map((item) => item.volumeInfo || {})
    .find((info) => info.description && titleOverlap(title, info.title) >= 0.6);
  if (!v) return null;
  return {
    description: plainText(v.description).slice(0, MAX_DESCRIPTION),
    genre: (v.categories && v.categories[0]) || null,
    year: /^\d{4}/.test(v.publishedDate || "") ? Number(v.publishedDate.slice(0, 4)) : null,
    author: (v.authors && v.authors[0]) || author || null,
  };
}

export async function details(raw) {
  const key = String(raw || "").toLowerCase().trim();
  const hit = detailsCache.get(key);
  if (hit !== undefined) return hit;
  const { title, author } = parseNameParts(raw);
  let result = { description: null, genre: null, year: null, author: author || null };
  if (title.length >= 2) {
    const it = await withTimeout(detailsFromItunes(title, author).catch(() => null), 3000, null);
    const best = it || (await withTimeout(detailsFromGoogleBooks(title, author).catch(() => null), 3000, null));
    if (best) result = best;
  }
  detailsCache.set(key, result, result.description ? undefined : 10 * 60 * 1000);
  return result;
}

// Mirrors runSearch's enrichWithin: attach covers within a budget; slow ones
// resolve in the background and fill the cache for the next search.
const ENRICH_BUDGET_MS = 3000;
export async function enrichWithin(items) {
  const out = items.map((r) => ({ ...r, poster: r.poster || null, author: parseNameParts(r.name).author || null }));
  const lookups = items.map((r, i) =>
    limitMeta(async () => {
      if (out[i].poster) return; // a real cover from the site beats a guess
      const meta = await enrich(r.name);
      out[i] = { ...out[i], poster: meta.poster || null, author: meta.author || null };
    })()
  );
  await withTimeout(Promise.all(lookups), ENRICH_BUDGET_MS, undefined);
  return out.slice();
}

export const _titleOverlap = titleOverlap;
