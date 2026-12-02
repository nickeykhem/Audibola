// src/solo/piratebay.js — The PirateBay as the second torrent source.
//
// Why: ABB's cooldown should never mean "no torrents today", and TPB carries
// audiobooks ABB misses. apibay.org is TPB's own JSON API — one plain GET,
// rows with info_hash/seeders/size, no HTML scraping, no Cloudflare dance,
// and a completely different host from ABB (different failure domain).
//
// cat=102 is TPB's "Audiobooks" category; without it the ebook floodgates
// open (searches return EPUB torrents of every popular novel).
import { fetchHtml } from "./transport";
import { TTLCache } from "./cache";

const TPB_TIMEOUT_MS = 12000;
const MAX_ROWS = 12;
const tpbCache = new TTLCache(5 * 60 * 1000);

export function pirateBayUrl(query) {
  const q = String(query || "").trim().toLowerCase();
  return `https://apibay.org/q.php?q=${encodeURIComponent(q)}&cat=102`;
}

// apibay answers a bare JSON array; "no results" is a single sentinel row
// with id "0" and a zero hash — both filtered below, plus a strict hash
// shape check so a surprise response degrades to zero rows, never garbage.
export function parsePirateBayRows(text) {
  let rows;
  try {
    rows = JSON.parse(text);
  } catch (_) {
    const e = new Error("PirateBay returned something unexpected.");
    e.code = "tpbShape";
    throw e;
  }
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    if (!r || !r.id || r.id === "0") continue;
    const hash = String(r.info_hash || "").toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(hash)) continue;
    const name = String(r.name || "").replace(/\s+/g, " ").trim();
    if (!name) continue;
    out.push({
      name,
      infohash: hash,
      magnet: `magnet:?xt=urn:btih:${hash}`,
      size: Number(r.size) || 0,
      seeders: Number(r.seeders) || 0,
      tracker: "PirateBay",
      poster: null,
      detailUrl: null,
      format: null,
      bitrate: null,
    });
    if (out.length >= MAX_ROWS) break;
  }
  return out;
}

// One polite request per (query, 5 min). Failures throw — the engine turns
// them into warnings beside AudiobookBay's results, never into a dead search.
export async function searchPirateBay(query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const key = q;
  const hit = tpbCache.get(key);
  if (hit) return hit;
  const html = await fetchHtml(pirateBayUrl(q), { timeoutMs: TPB_TIMEOUT_MS, allowWebview: false });
  const items = parsePirateBayRows(html);
  items.sort((a, b) => b.seeders - a.seeders);
  tpbCache.set(key, items);
  return items;
}
