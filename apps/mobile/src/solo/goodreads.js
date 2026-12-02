// src/solo/goodreads.js — the user's own Goodreads shelf as a Discover source.
//
// Why this exists: ABB answers "what's new", Goodreads answers "what do I
// actually want next". And when ABB's anti-scraper cooldown has the app in
// a headlock, Goodreads is a different host — browsing the shelf never
// touches ABB at all.
//
// The door: Goodreads killed its public API (2020) and retired the shelf
// RSS feeds (October 2026 — every list_rss URL now 404s), and shelf HTML
// went login-only. The embeddable blog widget page is what survives WITHOUT
// a key or login: GET /review/custom_widget/<user_id>?shelf=... returns a
// small JS snippet — var widget_code = '<escaped HTML>' — carrying up to
// 100 shelf entries with title, author, cover art and the Goodreads book id
// (inside the cover URL). One polite request, cached for 10 minutes.
//
// Tapping a shelf tile runs an ABB search for "title author" (the Search
// screen's own flow) — Goodreads is the wish list, ABB stays the torrent
// index. Nothing here talks to TorBox or ABB until the user taps.
//
// Terms caveat: Goodreads' ToS dislikes bulk "robots and data mining";
// this is a personal shelf fetched once per 10 minutes from the user's own
// device. Keep it that way — do not fan out or prefetch per-book pages.

import { Dimensions } from "react-native";

import { fetchHtml } from "./transport";
import { TTLCache } from "./cache";

// Cover cut requested from the Goodreads CDN. Phones ask for 600px (grid cells
// are ~330 physical px — that's 1.8x, plenty). Tablets get 1000px: a Tab S10+
// draws ~480 physical px per cell on a 340-ppi panel, where a 600px source is
// only ~1.25x and reads soft — and for niche books with small originals the
// CDN just caps at the original, so asking big never hurts, only phones pay.
export function coverCut(shortestSidePx) {
  return shortestSidePx >= 520 ? "_SX1000_" : "_SX600_";
}

const COVER_CUT = coverCut(
  Math.min(Dimensions.get("window").width, Dimensions.get("window").height)
);

const shelfCache = new TTLCache(10 * 60 * 1000);

// Accepts a bare id ("12345678") or a pasted profile/widget URL
// ("https://www.goodreads.com/user/show/12345678-nickey").
export function parseGoodreadsUserId(input) {
  const s = String(input || "").trim();
  if (!s) return null;
  const m = s.match(/user\/show\/(\d+)/) || s.match(/^(\d+)$/) || s.match(/^\/?(\d+)\/[a-z0-9-]*$/i);
  return m ? m[1] : null;
}

export function goodreadsWidgetUrl(userId, shelf = "to-read", count = 40) {
  const slug = String(shelf || "to-read").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  const n = Math.max(1, Math.min(100, Number(count) || 40));
  // widget_id only namespaces the CSS classes; the response caches a widget
  // by id, so every fetch uses a fresh one.
  return (
    `https://www.goodreads.com/review/custom_widget/${encodeURIComponent(userId)}` +
    `?shelf=${encodeURIComponent(slug)}&widget_id=${Date.now()}` +
    `&num_books=${n}&sort=date_added&order=d&cover_size=small&use_https=true`
  );
}

function decodeEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;|&#0?39;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d) || 32))
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(s) {
  return decodeEntities(String(s || "").replace(/<[^>]*>/g, ""));
}

// The escaped HTML inside `var widget_code = '...'`. The payload is one or
// more JS single-quoted string literals; scan them properly (the response
// has no trailing semicolons and later code uses quotes too).
function unwrapWidgetCode(text) {
  let at = text.indexOf("var widget_code");
  if (at === -1) return null;
  let out = "";
  let pos = at;
  for (let guard = 0; guard < 40 && pos !== -1; guard++) {
    const open = text.indexOf("'", pos);
    if (open === -1) break;
    let i = open + 1;
    let body = "";
    while (i < text.length) {
      const ch = text[i];
      if (ch === "\\") {
        body += text[i] + (text[i + 1] || "");
        i += 2;
        continue;
      }
      if (ch === "'") break;
      body += ch;
      i += 1;
    }
    out += body;
    pos = -1;
    const tail = text.slice(i + 1, i + 40);
    const more = tail.match(/^\s*\+?=\s*'/); // `+= '...'` continuation
    if (more) pos = i + 1 + more[0].length - 1;
  }
  if (!out) return null;
  return out
    .replace(/\\(["'\\/])/g, "$1")
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, " ");
}

// One block per book: gr_custom_each_container_<id> wrappers with the title,
// author and cover links Goodreads' own widget template renders.
export function parseGoodreadsWidget(text) {
  const html = unwrapWidgetCode(String(text || ""));
  if (html === null) return null; // not the widget snippet at all
  const blocks = html.split(/gr_custom_each_container_\d+/).slice(1);
  const out = [];
  for (const block of blocks) {
    const titleM = block.match(/gr_custom_title_\d+[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/);
    if (!titleM) continue;
    const title = stripTags(titleM[1]);
    if (!title) continue;
    const authorM =
      block.match(/gr_custom_author_\d+[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/) ||
      block.match(/gr_custom_author_\d+[^>]*>([\s\S]*?)<\/div>/);
    const author = authorM ? stripTags(authorM[1]).replace(/^\s*by\s+/i, "") : "";
    const coverM = block.match(/<img[^>]+src="([^"]+gr-assets[^"]+)"/);
    const poster = coverM
      ? decodeEntities(coverM[1]).replace(/_SX\d+_/g, COVER_CUT)
      : null;
    // The book id lives in the cover path: …/books/<ts>l/<bookId>._SX50_.jpg
    const idM = poster && poster.match(/\/(\d+)(?:\._|\.jpg)/);
    const reviewM = block.match(/\/review\/show\/(\d+)/);
    const grBookId = idM ? idM[1] : reviewM ? `r${reviewM[1]}` : null;
    const starM = block.match(/staticStars[\s\S]*?<\/span>/);
    const stars = starM
      ? (starM[0].match(/<img[^>]+src="[^"]*star(?!_inactive)[^"]*"/g) || []).length
      : 0;
    if (!grBookId) continue;
    out.push({ grBookId, title, author, poster, stars: stars || null });
  }
  return out;
}

// One polite request → engine-shaped Discover rows. `search` is what the
// home grid runs when the tile is tapped (ABB search by title + primary
// author — the same lowercase path abb.search() already normalizes).
export async function latestFromGoodreads(userId, shelf = "to-read", count = 40) {
  const id = parseGoodreadsUserId(userId);
  if (!id) {
    const e = new Error("Add your Goodreads user number (from your profile link) in Settings.");
    e.code = "grUnset";
    throw e;
  }
  const slug = String(shelf || "to-read").trim() || "to-read";
  const key = `${id}|${slug}`;
  let books = shelfCache.get(key);
  if (!books) {
    const html = await fetchHtml(goodreadsWidgetUrl(id, slug, count));
    const parsed = parseGoodreadsWidget(html);
    if (!parsed) {
      const e = new Error("Goodreads answered something unexpected — the shelf widget may have changed.");
      e.code = "grShape";
      throw e;
    }
    books = parsed;
    shelfCache.set(key, books);
  }
  const results = books.map((b) => ({
    id: `gr:${b.grBookId}`,
    source: "Goodreads",
    title: b.title,
    author: b.author || "",
    poster: b.poster || null,
    cached: null,
    grBookId: b.grBookId,
    stars: b.stars || null,
    search: `${b.title}${b.author ? ` ${String(b.author).split(/\s*&\s*|\s+and\s+/)[0].trim()}` : ""}`.replace(/\s+/g, " ").trim(),
  }));
  return { results, total: results.length };
}
