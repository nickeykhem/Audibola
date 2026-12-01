// src/solo/abb.js — AudiobookBay scraper, running on-device.
// Port of the addon's sources.js (ABB part): list page → detail pages →
// normalized torrents { name, infohash, magnet, size, seeders, tracker, format, bitrate }.
//
// Robustness rules learned on real networks:
// - Only <div class="postTitle"> rows count as listings. Sidebar widgets also
//   emit bookmark links (20 of them on a live search page) — counting those
//   made "latest" feeds show popular-but-unrelated books.
// - A search query containing ANY CAPITAL LETTER gets 301-redirected to the
//   homepage (verified live 2026-12-01) — queries are lowercased before
//   hitting ?s=. A redirect without a capital in the query is the homepage
//   fallback below; a real search page carries the archiveTitle marker.
// - When every detail fetch fails that is a network block, not "no results" —
//   throw so the app says so instead of lying.
// - The whole host is IP-blocked on some ISPs. Try the user domain, then .lu,
//   then .to; after a full miss, remember "ABB down" for 10 minutes so other
//   sources answer immediately.
// - Politeness IS availability: the site IP-bans bursty clients for 4–7 days
//   and shares carrier-NAT IPs. Every ABB request goes through ONE serial,
//   spaced queue (fetchAbb below) — lists cache 10 min, book pages (whose
//   info hash IS the magnet) cache 24 h.
import { TTLCache, pLimit } from "./cache";
import { fetchHtml } from "./transport";

const listCache = new TTLCache(10 * 60 * 1000, 200);
const detailCache = new TTLCache(24 * 60 * 60 * 1000, 1000);

// Single choke point for ALL ABB traffic: requests START at least MIN_GAP_MS
// apart and at most two run concurrently. ABB's ban trigger is burst
// traffic (16 tabs at once), not steady low-rate browsing — this keeps the
// arrival rate ~5 req/s max 2 in flight, far under the radar, while still
// finishing a 13-request search inside the engine's 15 s race on slow links.
const limitAbb = pLimit(2);
const MIN_GAP_MS = 200;
let nextSlotAt = 0;
function fetchAbb(url, opts) {
  // Slot is reserved at CALL time (not start time) so the gap paces request
  // STARTS even while earlier requests are still in flight.
  const wait = Math.max(0, nextSlotAt - Date.now());
  nextSlotAt = Math.max(nextSlotAt, Date.now()) + MIN_GAP_MS;
  const run = () => limitAbb(fetchHtml)(url, opts);
  return wait > 0 ? new Promise((r) => setTimeout(r, wait)).then(run) : run();
}

export function abbDomain(settings) {
  const raw = String(settings.abbDomain || "audiobookbay.lu").trim();
  return raw.replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

const FALLBACK_DOMAINS = ["audiobookbay.lu", "audiobookbay.is", "audiobookbay.to"];
const DOWN_TTL_MS = 10 * 60 * 1000;
let downUntil = 0; // whole-chain circuit breaker
let downReason = "";

export function abbNetworkState() {
  if (Date.now() < downUntil) return { down: true, reason: downReason };
  return { down: false, reason: "" };
}
function markDown(reason) {
  downUntil = Date.now() + DOWN_TTL_MS;
  downReason = String(reason || "").slice(0, 160);
}
// External trip: the engine's race window expiring is treated the same as an
// all-domains-refused chain failure — the network can't answer — but with a
// SHORT penalty (a transient slow answer on a working network must not cage
// ABB for 10 min). Hard refusals keep the long TTL.
export function noteAbbBlocked(reason, ttlMs = DOWN_TTL_MS) {
  downUntil = Date.now() + ttlMs;
  downReason = String(reason || "").slice(0, 160);
}
const TIMEOUT_TTL_MS = 60 * 1000;
export const ABB_TIMEOUT_TTL_MS = TIMEOUT_TTL_MS;
export function _resetAbbState() { downUntil = 0; downReason = ""; } // tests

// ---- parsing ----
function stripTags(s) {
  return (s || "").replace(/<[^>]*>/g, "").trim();
}
function decodeEntities(s) {
  return (s || "")
    .replace(/&amp;/g, "&")
    .replace(/&#0?38;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#8217;/g, "\u2019")
    .replace(/&#8216;/g, "\u2018")
    .replace(/&#8211;/g, "\u2013")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}
function clean(s) {
  return decodeEntities(stripTags(s)).replace(/\s+/g, " ").trim();
}
function sizeToBytes(numStr, unit) {
  const n = parseFloat(String(numStr).replace(/,/g, ""));
  if (!isFinite(n)) return 0;
  const mult = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
  return Math.round(n * (mult[String(unit).toUpperCase()] || 1));
}

// Real listing rows only: <div class="postTitle"><h2><a href="/abss/…" …>T</a>
export function parseAbbList(html, domain) {
  const out = [];
  const seen = new Set();
  const rowRe = /<div class="postTitle">\s*<h2>\s*<a[^>]+href="(\/(?:abss|audio-books)\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = rowRe.exec(html)) !== null) {
    const title = clean(m[2]);
    if (!title || seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ title, detailUrl: `https://${domain}${m[1]}` });
  }
  return out;
}

// WordPress RSS feed (/feed) — a much lighter "latest additions" source than
// the homepage (~15 KB vs ~35 KB+ of HTML). Titles may be CDATA-wrapped and
// entities; links are absolute on the site's configured home domain and are
// rewritten to the domain that actually served us (detail pages must live on
// the same chain member whose hrefs resolve).
function unwrapCdata(s) {
  const m = /<!\[CDATA\[([\s\S]*?)\]\]>/i.exec(s || "");
  return m ? m[1] : s;
}
export function parseAbbFeed(xml, domain) {
  const out = [];
  const seen = new Set();
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(xml || "")) !== null) {
    const body = m[1];
    const t = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const l = body.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
    if (!t || !l) continue;
    const title = clean(unwrapCdata(t[1]));
    const href = clean(unwrapCdata(l[1])).replace(/^https?:\/\/[^/]+/i, `https://${domain}`);
    if (!title || !/\/(abss|audio-books)\//.test(href) || seen.has(href)) continue;
    seen.add(href);
    out.push({ title, detailUrl: href });
  }
  return out;
}

// Marker that the HTML is a real search-results page, not a homepage redirect.
export function isAbbSearchPage(html) {
  return /archiveTitle/i.test(html || "");
}

function grabField(html, label) {
  const cell = html.match(new RegExp(label + "\\s*:?\\s*<\\/td>\\s*<td[^>]*>\\s*([^<]{1,40})", "i"));
  if (cell) return clean(cell[1]);
  const inline = html.match(new RegExp(label + "\\s*:?\\s*([A-Za-z0-9 .,/+]{1,40})", "i"));
  return inline ? clean(inline[1]) : null;
}

export function parseAbbDetail(html) {
  let infohash = null;
  const idx = html.search(/info\s*hash/i);
  if (idx !== -1) {
    const after = html.slice(idx, idx + 400);
    const h = after.match(/([A-Fa-f0-9]{40})/);
    if (h) infohash = h[1].toLowerCase();
  }
  if (!infohash) {
    const mag = html.match(/xt=urn:btih:([0-9A-Fa-f]{40})/i);
    if (mag) infohash = mag[1].toLowerCase();
  }
  const trackers = [];
  const trRe = /(udp|https?):\/\/[^\s"'<>]+/gi;
  let t;
  while ((t = trRe.exec(html)) !== null) {
    const url = t[0];
    if (/announce/i.test(url) || url.startsWith("udp://")) trackers.push(url);
  }
  let size = 0;
  const sIdx = html.search(/file\s*size/i);
  if (sIdx !== -1) {
    const sm = html.slice(sIdx, sIdx + 120).match(/([\d.,]+)\s*(B|KB|MB|GB|TB)s?\b/i);
    if (sm) size = sizeToBytes(sm[1], sm[2]);
  }
  const format = grabField(html, "Format");
  let bitrate = grabField(html, "Bitrate");
  if (bitrate && !/kbps/i.test(bitrate)) bitrate = bitrate.replace(/\s+/g, " ").trim();
  return { infohash, trackers: [...new Set(trackers)], size, format, bitrate };
}

export function buildMagnet(infohash, trackers, name) {
  if (!trackers || trackers.length === 0) return null;
  const dn = name ? `&dn=${encodeURIComponent(name)}` : "";
  const tr = trackers.map((x) => `&tr=${encodeURIComponent(x)}`).join("");
  return `magnet:?xt=urn:btih:${infohash}${dn}${tr}`;
}

// ---- fetching ----
function cachedDetail(url) {
  const hit = detailCache.get(url);
  if (hit !== undefined) return Promise.resolve(hit);
  return fetchAbb(url).then((text) => {
    detailCache.set(url, text);
    return text;
  });
}

// List pages go through the domain chain; detail pages stay on the domain
// that served the list (its hrefs are the ones that resolve).
// opts.parser: row extractor (HTML list by default, RSS for the feed path).
// opts.bust: drop cached copies first (used to retry a homepage redirect with
// a genuinely fresh fetch instead of re-reading the same cached homepage).
async function fetchListAcrossDomains(settings, path, { parser = parseAbbList, bust = false } = {}) {
  const chain = [];
  const push = (d) => d && !chain.includes(d) && chain.push(d);
  push(abbDomain(settings));
  FALLBACK_DOMAINS.forEach(push);
  const errs = [];
  for (const domain of chain) {
    const cacheKey = `https://${domain}${path}`;
    if (bust) listCache.delete(cacheKey);
    const hit = listCache.get(cacheKey);
    if (hit !== undefined) {
      const rows = parser(hit, domain);
      if (rows.length) return { text: hit, domain, rows };
      continue; // cached junk (e.g. a redirected homepage) — fetch fresh below
    }
    try {
      const text = await fetchAbb(cacheKey, { timeoutMs: 15000 });
      listCache.set(cacheKey, text);
      const rows = parser(text, domain);
      if (rows.length) return { text, domain, rows };
      errs.push(`${domain}: no listings parsed`);
    } catch (err) {
      errs.push(`${domain}: ${String(err.message).slice(0, 80)}`);
    }
  }
  throw Object.assign(new Error(errs.join("; ")), { abbChainFailed: true });
}

// Turn parsed rows into playable torrents; surface mass-fetch failures.
async function torrentsFromRows(rows) {
  const posts = rows.slice(0, 12);
  const settled = await Promise.allSettled(
    posts.map(async (p) => {
      const detailHtml = await cachedDetail(p.detailUrl);
      const { infohash, trackers, size, format, bitrate } = parseAbbDetail(detailHtml);
      if (!infohash) return null;
      return {
        name: p.title,
        infohash,
        magnet: buildMagnet(infohash, trackers, p.title),
        size,
        seeders: 0,
        tracker: "AudiobookBay",
        format: format || null,
        bitrate: bitrate || null,
      };
    })
  );
  const items = settled.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
  const failed = settled.length - items.length;
  if (posts.length && !items.length) {
    throw Object.assign(
      new Error(`AudiobookBay answered but none of the ${posts.length} book pages could be opened (network blocked or site throttling).`),
      { allDetailFetchesFailed: true }
    );
  }
  return { items, failed };
}

export async function searchAudiobookBay(settings, query, page = 1) {
  const net = abbNetworkState();
  if (net.down) return { items: [], skipped: `ABB skipped: ${net.reason}` };
  // ABB 301-redirects any query containing a capital letter to its homepage
  // (site behaviour, verified live) — the search is case-insensitive, so
  // lowercasing is free and removes most "homepage noise results".
  const q = String(query || "").trim().toLowerCase();
  const pagePath = page > 1 ? `/page/${page}` : "";
  const path = `${pagePath}/?s=${encodeURIComponent(q)}`;
  let first;
  try {
    first = await fetchListAcrossDomains(settings, path);
  } catch (err) {
    markDown(err.message);
    throw Object.assign(
      new Error(`AudiobookBay is unreachable from this network (tried: ${err.message}).`),
      { abbChainFailed: true }
    );
  }
  // Homepage-redirect quirk: real search pages carry the archiveTitle marker.
  if (!isAbbSearchPage(first.text)) {
    let retry = null;
    try {
      retry = await fetchListAcrossDomains(settings, path, { bust: true });
    } catch (_) { /* report the readable error below */ }
    if (!retry || !isAbbSearchPage(retry.text)) {
      throw new Error(
        "AudiobookBay keeps redirecting searches to its homepage — your IP is likely in the site's temporary scraper cooldown (4-7 days on bursts). Try again later or paste a book link below."
      );
    }
    const done = await torrentsFromRows(retry.rows);
    return { items: done.items, failed: done.failed, domain: retry.domain };
  }
  const done = await torrentsFromRows(first.rows);
  return { items: done.items, failed: done.failed, domain: first.domain };
}

// Discover feed: newest uploads. The WordPress RSS feed (/feed) carries the
// same LATEST ADDITIONS as the homepage at a fraction of the bytes, so it is
// tried first; the homepage stays the fallback whenever the feed cannot
// answer or stops parsing (site plugin changes etc.).
export async function latestAudiobookBay(settings, page = 1) {
  if (abbNetworkState().down) return { items: [], skipped: true };
  const feedPath = page > 1 ? `/feed?paged=${page}` : "/feed";
  let first = null;
  try {
    first = await fetchListAcrossDomains(settings, feedPath, { parser: parseAbbFeed });
  } catch (_) {
    first = null; // the homepage attempt below still produces the real error
  }
  if (!first) {
    const homePath = page > 1 ? `/page/${page}` : "/";
    try {
      first = await fetchListAcrossDomains(settings, homePath);
    } catch (err) {
      markDown(err.message);
      throw Object.assign(new Error(`AudiobookBay unreachable: ${err.message}`), { abbChainFailed: true });
    }
  }
  const done = await torrentsFromRows(first.rows);
  return { items: done.items, failed: done.failed, domain: first.domain };
}

// quality score for ranking (same weights as the server)
export function qualityScore(item) {
  let score = 0;
  const br = item.bitrate && String(item.bitrate).match(/(\d+)/);
  if (br) score += Math.min(parseInt(br[1], 10), 512) * 10;
  const fmt = (item.format || "").toLowerCase();
  if (/m4b/.test(fmt)) score += 400;
  else if (/flac|m4a|aac/.test(fmt)) score += 200;
  else if (/mp3/.test(fmt)) score += 100;
  score += Math.min((item.size || 0) / (1024 * 1024), 2000) * 0.1;
  return Math.round(score);
}
