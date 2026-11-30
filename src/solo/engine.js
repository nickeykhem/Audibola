// src/solo/engine.js — the on-device replacement for the BusTAudio server.
// Same response shapes the app already consumes from /app/*, produced by the
// ported modules: abb (torrents → TorBox) + archiveorg (direct files) +
// torbox (resolve) + covers (art/synopsis).
//
// Two sources, deliberately: ABB's host is IP-blocked on some networks (the
// user's ISP kills it without a proxy, discovered on-device), while
// archive.org is broadly reachable and needs no relay. Search runs both in
// parallel and merges; Discover shows "latest" from whichever answers.
import { searchAudiobookBay, latestAudiobookBay, qualityScore, abbNetworkState, abbDomain } from "./abb";
import { searchArchiveOrg, expandArchiveItem, probeArchiveOrg } from "./archiveorg";
import { enrichWithin, details as fetchDetails, parseNameParts } from "./covers";
import { checkCachedMany, resolveStreams, formatBytes, validateKey } from "./torbox";
import { encodeItemId, encodeArchiveItemId, decodeItemId } from "./itemid";
import { getSettings } from "./settings";
import { fetchJson } from "./transport";
import { withTimeout } from "./cache";

// Hard ceiling on AudiobookBay's whole contribution to a query. On networks
// that black-hole ABB (the user's home ISP), 3 domains × timeouts can burn
// ~90s; Archive.org must not be held hostage behind it.
const ABB_DEADLINE_MS = 12000;
const abbRaced = (p, fallbackMsg) =>
  withTimeout(p, ABB_DEADLINE_MS, { items: [], skipped: fallbackMsg });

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
    source: r.archiveId ? "Archive.org" : "AudiobookBay",
  };
}

// Shared tail: TorBox cache-check the torrent items, rank, attach covers.
// Archive.org items are always instantly playable (direct HTTPS + Range), so
// they count as "cached" for the ⚡ badge and survive instant-only.
async function finalize(items, settings) {
  let cachedSet = new Set();
  const hashes = items.filter((r) => !r.archiveId).map((r) => r.infohash).filter(Boolean);
  if (settings.apiKey && hashes.length) {
    cachedSet = await checkCachedMany(settings.apiKey, hashes);
  }
  for (const r of items) r.cached = r.archiveId ? true : !!(r.infohash && cachedSet.has(r.infohash));
  if (settings.instantOnly) items = items.filter((r) => r.cached);

  items.sort((a, b) => {
    if (!!a.cached !== !!b.cached) return a.cached ? -1 : 1;
    // Torrents rank among themselves by quality; archive items keep source order.
    if (!a.archiveId && !b.archiveId) {
      const qa = qualityScore(a);
      const qb = qualityScore(b);
      if (qa !== qb) return qb - qa;
      return (b.seeders || 0) - (a.seeders || 0);
    }
    if (!!a.archiveId !== !!b.archiveId) return a.archiveId ? 1 : -1;
    return 0;
  });

  const enriched = await enrichWithin(items);
  return enriched.map(shapeResult);
}

// /app/search equivalent → { results: [...], warnings: [...] }
export async function search(query, page = 1) {
  const settings = await getSettings();
  const warnings = [];
  const [abbRes, arRes] = await Promise.allSettled([
    abbRaced(searchAudiobookBay(settings, query, page), "AudiobookBay timed out (network slow or blocked) — skipped."),
    searchArchiveOrg(settings, query, page),
  ]);

  let abbItems = [];
  if (abbRes.status === "fulfilled") {
    abbItems = abbRes.value.items || [];
    if (abbRes.value.skipped) warnings.push(abbRes.value.skipped);
  } else {
    warnings.push(abbRes.reason?.message || "AudiobookBay failed.");
  }
  let arItems = arRes.status === "fulfilled" ? arRes.value || [] : [];
  if (arRes.status === "rejected") warnings.push(arRes.reason?.message || "Archive.org failed.");

  if (!abbItems.length && !arItems.length) {
    if (abbRes.status === "rejected" || arRes.status === "rejected") {
      throw new Error(warnings.join(" "));
    }
    return { results: [], warnings }; // genuinely no match anywhere
  }
  const results = await finalize([...abbItems, ...arItems], settings);
  return { results, warnings };
}

// Discover feed → { results, warnings }. ABB newest + archive favourites.
export async function latest(page = 1) {
  const settings = await getSettings();
  const warnings = [];
  const [abbRes, arRes] = await Promise.allSettled([
    abbRaced(latestAudiobookBay(settings, page), "AudiobookBay timed out (network slow or blocked) — skipped."),
    archiveArrivals(page),
  ]);
  const abbItems = abbRes.status === "fulfilled" ? abbRes.value.items || [] : [];
  if (abbRes.status === "fulfilled" && abbRes.value.skipped) warnings.push(abbRes.value.skipped);
  if (abbRes.status === "rejected") warnings.push(abbRes.reason?.message || "AudiobookBay failed.");
  const arItems = arRes.status === "fulfilled" ? arRes.value || [] : [];
  if (arRes.status === "rejected") warnings.push("Archive.org unavailable.");

  if (!abbItems.length && !arItems.length) throw new Error(warnings.join(" ") || "No sources reachable.");
  const results = await finalize([...abbItems, ...arItems], settings);
  return { results, warnings };
}

// Most-listened LibriVox uploads, page-walked and expanded to playable files.
async function archiveArrivals(page = 1) {
  const rows = 12;
  const start = (Math.max(1, page) - 1) * rows;
  const q = 'collection:("librivoxaudio") AND mediatype:audio';
  const url =
    "https://archive.org/advancedsearch.php" +
    `?q=${encodeURIComponent(q)}` +
    "&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator" +
    `&rows=${rows}&start=${start}&sort%5B%5D=-downloads&sort%5B%5D=identifier&output=json`;
  const j = await fetchJson(url, { timeoutMs: 12000 });
  const docs = (j && j.response && j.response.docs) || [];
  const seeds = docs.map((d) => ({
    identifier: d.identifier,
    title: String(d.title || "").split(" / ")[0].trim(),
    creator: d.creator && !/^(various|unknown)$/i.test(String(d.creator)) ? String(d.creator) : null,
  }));
  const settled = await Promise.allSettled(seeds.map((s) => expandArchiveItem(s)));
  return settled.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
}

// /app/streams/:id equivalent — dispatches by id prefix.
export async function getStreams(id) {
  const settings = await getSettings();
  const item = decodeItemId(id);
  if (!item) throw new Error("Unknown book id — search again for this title.");
  if (item.legacyComic) throw new Error("Comics were removed in 3.0.");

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
    parseNameParts,
  });
  return {
    ready: !!r.ready,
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
  const [torboxKeyValid, archiveUp] = await Promise.all([
    settings.apiKey ? validateKey(settings.apiKey) : Promise.resolve(false),
    probeArchiveOrg(),
  ]);
  const net = abbNetworkState();
  return {
    ok: true,
    mode: "solo",
    version: "solo-2.0",
    torboxKeyValid,
    abbDomain: settings.abbDomain,
    abbStatus: net.down ? "unreachable" : "unknown", // refreshed by real searches
    archiveStatus: archiveUp ? "up" : "unreachable",
    instantOnly: settings.instantOnly,
  };
}

export { abbDomain };
