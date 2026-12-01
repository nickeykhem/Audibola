// src/solo/engine.js — the on-device replacement for the BusTAudio server.
// Same response shapes the app already consumes from /app/*, produced by the
// ported modules: abb (torrents → TorBox) + torbox (resolve) + covers.
//
// AudiobookBay is THE source. On networks that IP-block ABB the app reports
// that plainly instead of substituting another catalogue. (Archive.org
// remains decodeable for books saved to the library in earlier versions —
// see itemid.js "arv:" — but is no longer searched or browsed.)
import { searchAudiobookBay, latestAudiobookBay, qualityScore, abbNetworkState, abbDomain, noteAbbBlocked, ABB_TIMEOUT_TTL_MS, hydrateAbbBook } from "./abb";
import { latestFromGoodreads } from "./goodreads";
import { searchPirateBay } from "./piratebay";
import { parseImportLink } from "./linkimport";
import { expandArchiveItem } from "./archiveorg";
import { enrichWithin, details as fetchDetails, parseNameParts } from "./covers";
import { checkCachedMany, resolveStreams, formatBytes, validateKey } from "./torbox";
import { encodeItemId, encodeArchiveItemId, decodeItemId } from "./itemid";
import { getSettings } from "./settings";
import { withTimeout } from "./cache";

// Hard ceiling on AudiobookBay's whole contribution to a query. On networks
// that black-hole ABB (the user's home ISP), 3 domains × timeouts can burn
// ~90s; Archive.org must not be held hostage behind it. A full-window
// timeout IS the blocked-network signal, so it also trips the breaker in
// abb.js — later queries skip ABB instantly for 10 min instead of re-paying
// the wait on every search.
const ABB_DEADLINE_MS = 15000;
const ABB_TIMEOUT_MSG = "AudiobookBay timed out (network slow or blocked) — skipped.";
const abbRaced = (p, fallbackMsg) =>
  withTimeout(p, ABB_DEADLINE_MS, { items: [], skipped: fallbackMsg, timedOut: true });

function prettyName(raw) {
  return String(raw || "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\((?:un)?abridged\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function shapeResult(r) {
  return {
    id: r.archiveId ? encodeArchiveItemId(r) : encodeItemId(r),
    type: "audiobook",
    title: prettyName(r.name),
    author: r.author || null,
    poster: r.poster || null,
    format: r.format || null,
    bitrate: r.bitrate || null,
    size: r.size || 0,
    sizeText: formatBytes(r.size) || null,
    cached: !!r.cached,
    source: r.archiveId ? "Archive.org" : r.tracker === "PirateBay" ? "PirateBay" : "AudiobookBay",
  };
}

// Shared tail: TorBox cache-check the torrent items, rank, attach covers.
// Archive.org items are always instantly playable (direct HTTPS + Range), so
// they count as "cached" for the ⚡ badge.
//
// browse=true (Discover): the AudiobookBay homepage IS the feed — its posts
// keep homepage order, source-first above the Archive.org favourites tail,
// and NO instant-only filtering (browsing must show the catalogue, not just
// what TorBox already holds; playback still resolves via TorBox as before).
// browse=false (Search): ABB matches rank above Archive matches (like the old
// Stremio plugin), then cached-first and quality among ABB's own rows.
async function finalize(items, settings, { browse = false } = {}) {
  let cachedSet = new Set();
  const hashes = items.filter((r) => !r.archiveId).map((r) => r.infohash).filter(Boolean);
  if (settings.apiKey && hashes.length) {
    cachedSet = await checkCachedMany(settings.apiKey, hashes);
  }
  for (const r of items) r.cached = r.archiveId ? true : !!(r.infohash && cachedSet.has(r.infohash));
  if (!browse && settings.instantOnly) items = items.filter((r) => r.cached);

  items.sort((a, b) => {
    const aa = !!a.archiveId;
    const bb = !!b.archiveId;
    if (aa !== bb) return aa ? 1 : -1; // ABB torrents first, Archive.org fills below
    if (aa) return 0; // archive keeps its own source order
    if (browse) return 0; // homepage curation order is the point of Discover
    if (!!a.cached !== !!b.cached) return a.cached ? -1 : 1;
    const qa = qualityScore(a);
    const qb = qualityScore(b);
    if (qa !== qb) return qb - qa;
    return (b.seeders || 0) - (a.seeders || 0);
  });

  const enriched = await enrichWithin(items);
  return enriched.map(shapeResult);
}

// /app/search equivalent → { results, warnings }
// PirateBay answers first, every time — but it no longer carries fresh indie
// audiobook releases (the ones ABB was built for), so ABB rides along
// OPPORTUNISTICALLY: it may hang, cooldown, or cage for days, so it may
// never gate the search. When `onUpdate` is given, PirateBay results are
// delivered as soon as they're ready (partial paint) and ABB merges in
// within a hard 8 s window — or is skipped in silence.
// `page` is accepted for call-site compatibility; apibay returns one page.
export async function search(query, page = 1, onUpdate = null) {
  const settings = await getSettings();
  const warnings = [];
  const abbPromise = searchAudiobookBay(settings, query, page).then(
    (res) => (res && res.skipped
      ? { items: [], failed: true, note: res.skipped }
      : { items: (res && res.items) || [], failed: false }),
    (err) => ({ items: [], failed: true, note: err?.message || "AudiobookBay failed." })
  );
  let tpbItems = [];
  let tpbFailed = false;
  try {
    tpbItems = await searchPirateBay(query);
  } catch (err) {
    tpbFailed = true;
    // Users see this verbatim on the error card — always name the source,
    // never leak a bare "HTTP 599 for https://…" transport line.
    const msg = String(err?.message || "");
    warnings.push(/piratebay/i.test(msg) ? msg : "PirateBay didn't answer: " + (msg || "network error") + ".");
  }
  if (onUpdate && tpbItems.length) {
    try {
      onUpdate({ results: await finalize(tpbItems, settings), warnings: [...warnings], partial: true });
    } catch (e) {
      /* a failed partial paint must never sink the real result */
    }
  }
  // ABB gets one hard 8 s window. Missing it trips the existing 60 s breaker,
  // so a dead ABB costs the NEXT searches nothing at all.
  const abb = await Promise.race([abbPromise, new Promise((r) => setTimeout(() => r({ capped: true }), 8000))]);
  let abbItems = [];
  let abbFailed = true;
  if (abb.capped) {
    noteAbbBlocked(ABB_TIMEOUT_MSG, ABB_TIMEOUT_TTL_MS);
    warnings.push(ABB_TIMEOUT_MSG);
  } else {
    abbItems = abb.items;
    abbFailed = abb.failed;
    if (abbFailed && abb.note) warnings.push(abb.note);
  }
  const seen = new Set(tpbItems.map((i) => i.infohash));
  const merged = [...tpbItems, ...abbItems.filter((i) => !seen.has(i.infohash))];
  if (!merged.length) {
    // One source answering "nothing" beats throwing; only a double failure
    // is an error worth the error card.
    if (tpbFailed && abbFailed) throw new Error(warnings.filter(Boolean).join(" "));
    return { results: [], warnings };
  }
  const results = await finalize(merged, settings);
  return { results, warnings };
}

// Goodreads shelf → { results } for the second Discover feed. Deliberately
// no ABB, no TorBox: this feed keeps working while ABB's anti-scraper
// cooldown is active. Tiles carry a `search` string the UI runs on tap.
export async function shelf() {
  const settings = await getSettings();
  return latestFromGoodreads(settings.grUser, settings.grShelf, 40);
}

// Discover feed → { results, warnings }. The AudiobookBay homepage, as-is.
export async function latest(page = 1) {
  const settings = await getSettings();
  const warnings = [];
  let abbItems = [];
  let abbFailed = false;
  try {
    const res = await abbRaced(latestAudiobookBay(settings, page), ABB_TIMEOUT_MSG);
    abbItems = res.items || [];
    if (res.timedOut) {
      noteAbbBlocked(ABB_TIMEOUT_MSG, ABB_TIMEOUT_TTL_MS);
      warnings.push(res.skipped);
      abbFailed = true;
    } else if (res.skipped) {
      warnings.push(res.skipped);
      abbFailed = true;
    }
  } catch (err) {
    abbFailed = true;
    if (err?.abbChainFailed) noteAbbBlocked(err.message);
    warnings.push(err?.message || "AudiobookBay failed.");
  }

  if (!abbItems.length) {
    if (abbFailed) throw new Error(warnings.join(" ") || "AudiobookBay is unreachable from this network.");
    return { results: [], warnings };
  }
  const results = await finalize(abbItems, settings, { browse: true });
  return { results, warnings };
}

// "Paste a link" import → { results: [one shaped item] }. The user browses
// the (browser-friendly) site themselves and copies the book page URL, or a
// raw magnet. One page fetch instead of a scrape sweep keeps us under the
// site's anti-bot radar; TorBox then handles fetch/stream as usual.
export async function importLink(input) {
  const settings = await getSettings();
  const item = await parseImportLink(input);
  const results = await finalize([item], settings, { browse: true });
  return { results, warnings: [] };
}

// Archive.org items saved by earlier versions still resolve for playback via
// getStreams (see "arv:" handling there); browsing/search never returns them.

// /app/streams/:id equivalent — dispatches by id prefix.
export async function getStreams(id, { force = false } = {}) {
  const settings = await getSettings();
  let item = decodeItemId(id);
  if (!item) throw new Error("Unknown book id — search again for this title.");
  if (item.legacyComic) throw new Error("Comics were removed in 3.0.");

  // Lazy Discover rows carry title+cover only — no torrent yet. The book page
  // (one paced fetch, 24 h cached) is opened NOW, when the user actually
  // chose this book, not speculatively for all 15 feed rows.
  if (!item.infohash && !item.magnet && item.detailUrl) {
    const fresh = await hydrateAbbBook(item.detailUrl);
    item = { ...item, ...fresh };
  }

  // Archive.org books stream straight from archive.org (no TorBox, no key).
  if (item.archiveId) {
    const done = await expandArchiveItem({ identifier: item.archiveId, title: item.name });
    if (!done || !done.files.length) throw new Error("That Archive.org item no longer has playable audio files.");
    return {
      ready: true,
      status: "ok",
      title: prettyName(item.name),
      type: "audiobook",
      format: done.format || null,
      bitrate: null,
      streams: done.files.map((f) => ({
        title: f.name.replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " "),
        url: f.url,
        filename: f.name,
        size: f.size || null,
      })),
    };
  }

  if (!settings.apiKey) throw new Error("Add your TorBox API key first (Settings → Connection).");
  const r = await resolveStreams(settings.apiKey, item, {
    instantOnly: settings.instantOnly,
    forceAdd: force,
    parseNameParts,
  });
  return {
    ready: !!r.ready,
    instantBlocked: !!r.instantBlocked,
    status: r.status || (r.ready ? "ok" : "preparing"),
    title: prettyName(item.name),
    type: "audiobook",
    format: item.format || null,
    bitrate: item.bitrate || null,
    streams: (r.files || []).map((f) => ({
      title: f.filename,
      url: f.url,
      filename: f.filename,
      size: f.size || null,
    })),
  };
}

// /app/details/:id equivalent
export async function getDetails(id) {
  const item = decodeItemId(id);
  if (!item) throw new Error("Unknown book id.");
  return { title: prettyName(item.name), ...(await fetchDetails(item.name)) };
}

// Health / setup check without a server: which sources can this network reach?
export async function health() {
  const settings = await getSettings();
  const torboxKeyValid = settings.apiKey ? await validateKey(settings.apiKey) : false;
  const net = abbNetworkState();
  return {
    ok: true,
    mode: "solo",
    version: "solo-2.0",
    torboxKeyValid,
    abbDomain: settings.abbDomain,
    abbStatus: net.down ? "unreachable" : "unknown", // refreshed by real searches
    instantOnly: settings.instantOnly,
  };
}

export { abbDomain };
