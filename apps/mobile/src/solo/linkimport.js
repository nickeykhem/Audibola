// src/solo/linkimport.js — "paste a link" book import.
// Browse AudiobookBay in a real browser (a human-sized request won't trip its
// anti-scraper temp-ban), copy the book's URL, and the app resolves just that
// ONE page: infohash + trackers + title + cover → TorBox does the rest.
// Also accepts raw magnet: links.
import { parseAbbDetail, buildMagnet } from "./abb";
import { magnetFromInfohash } from "./torbox";
import { fetchHtml } from "./transport";

function decodeEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&apos;|&#8217;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)));
}

// Book pages carry <h1 itemprop="name">Title - Author</h1> — that's the
// clean name; <title> is last resort (it bakes in "Audiobook M4B" junk).
export function titleFromPage(html, fallbackUrl) {
  const h = (html || "").match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  let name = decodeEntities((h && h[1]) || "").trim();
  if (!name) {
    const t = (html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    name = decodeEntities((t && t[1]) || "").trim();
  }
  name = name
    .replace(/\s*[|–—-]\s*(audiobook\s?bay|abb\b).*$/i, "")
    .replace(/\s*[:|–—-]\s*(download|free)\s.*$/i, "")
    .trim();
  if (!name && fallbackUrl) {
    const slug = String(fallbackUrl).split("/").filter(Boolean).pop() || "";
    name = decodeURIComponent(slug).replace(/[-_]+/g, " ").replace(/\.(html?|php)$/i, "").trim();
  }
  return name || "Pasted book";
}

// ABB detail pages hotlink covers to external hosts (postimg, picsum, …) and
// tag the cover with alt text. Grab the largest looking content <img> that is
// NOT a site asset (images/, smilies, gravatar, banners).
const SITE_ASSET = /(\/images\/|smiley|gravatar|\/logo|banner|\.gif(\?|$))/i;
export function coverFromPage(html) {
  const h = String(html || "");
  const tags = h.match(/<img[^>]+>/gi) || [];
  let fallback = null;
  for (const tag of tags.slice(0, 15)) {
    const src = (tag.match(/src=["']([^"']+)["']/i) || [])[1] || "";
    if (!src || !/^https?:\/\//i.test(src) || SITE_ASSET.test(src)) continue;
    const alt = (tag.match(/alt=["']([^"']+)["']/i) || [])[1] || "";
    if (/cover|audiobook|[A-Z].{5,}/.test(alt) || /cover/i.test(src)) return src;
    fallback = fallback || src;
  }
  return fallback;
}

function fromMagnet(magnet) {
  const h = magnet.match(/btih[:=]([0-9a-fA-F]{40})/);
  const dn = magnet.match(/[?&]dn=([^&\s]+)/);
  const name = dn ? decodeURIComponent(dn[1]).replace(/\.(zip|rar)\b/i, "") : null;
  const trackers = [...new Set(magnet.match(/tr=[^&\s]+/g) || [])].map((x) => decodeURIComponent(x.slice(3)));
  return {
    magnet,
    infohash: h ? h[1].toLowerCase() : null,
    name: name || (h ? `Torrent ${h[1].slice(0, 10)}…` : "Pasted magnet"),
    trackers,
    size: 0,
    format: null,
    bitrate: null,
    poster: null,
  };
}

// input: magnet: URI, or any http(s) page URL expected to contain the torrent.
// Returns a raw engine item ({name, infohash, magnet, ...}) ready for finalize().
export async function parseImportLink(input, { timeoutMs = 20000 } = {}) {
  const raw = String(input || "").trim().replace(/^["'\s]+|["'\s]+$/g, "");
  if (!raw) throw new Error("Paste a book link or a magnet first.");

  if (/^magnet:/i.test(raw)) {
    const it = fromMagnet(raw);
    if (!it.infohash && !/btih/i.test(raw)) {
      throw new Error("That magnet has no readable infohash — copy the full magnet from the site again.");
    }
    if (it.infohash && !it.trackers.length) it.magnet = magnetFromInfohash(it.infohash, it.name);
    return it;
  }

  // Bare 40-char infohash (handy when typing instead of pasting).
  if (/^[0-9a-fA-F]{40}$/.test(raw)) {
    const hash = raw.toLowerCase();
    return {
      magnet: magnetFromInfohash(hash, null),
      infohash: hash,
      name: `Torrent ${hash.slice(0, 10)}…`,
      trackers: [],
      size: 0,
      format: null,
      bitrate: null,
      poster: null,
    };
  }

  if (!/^https?:\/\//i.test(raw)) {
    throw new Error("That doesn't look like a link or a magnet — copy the book page URL from your browser.");
  }

  // One page. If ABB challenges/bans the app fetcher, fetchHtml already falls
  // back to the in-app browser solve path (real UA + cookies), which a
  // scraper-rate soft-ban doesn't affect.
  const html = await fetchHtml(raw, { timeoutMs });
  const d = parseAbbDetail(html);
  let magnet = (html.match(/magnet:\?[^"'\s<>]+/i) || [])[0] || null;
  let infohash = d.infohash;
  if (!infohash && magnet) {
    const h = magnet.match(/btih[:=]([0-9a-fA-F]{40})/i);
    if (h) infohash = h[1].toLowerCase();
  }
  if (!infohash && !magnet) {
    throw new Error("No torrent found on that page — open the book's own page (…/abss/…) and copy that URL.");
  }
  const name = titleFromPage(html, raw);
  const trackers = [...new Set((magnet ? (magnet.match(/tr=[^&\s]+/g) || []).map((x) => decodeURIComponent(x.slice(3))) : []) .concat(d.trackers || []))];
  return {
    infohash,
    magnet: magnet || buildMagnet(infohash, trackers, name),
    name,
    trackers,
    size: d.size || 0,
    format: d.format || null,
    bitrate: d.bitrate || null,
    poster: coverFromPage(html),
    imported: true,
  };
}
