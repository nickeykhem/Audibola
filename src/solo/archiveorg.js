// src/solo/archiveorg.js — Archive.org audiobook source, running on-device.
// Unlike AudiobookBay (torrent → TorBox relay), Archive.org serves the audio
// files directly over plain HTTPS with Range support: the phone plays and
// downloads these itself, no TorBox or proxy involved. That matters because
// ABB's host is network-blocked on some connections (e.g. this user's home
// ISP) while archive.org is reachable everywhere — search stops dead-ending
// when ABB is down.
import { TTLCache, pLimit, withRetry } from "./cache";
import { fetchJson } from "./transport";

const AUD_EXT = /\.(m4b|m4a|mp3|flac|ogg|oga)$/i;
const SINGLE_FILE_EXT = /\.m4b$/i;

const searchCache = new TTLCache(5 * 60 * 1000, 60);
const metaCache = new TTLCache(60 * 60 * 1000, 400);
const limitAr = pLimit(5);

// Scopes, most precise first. Title-scope inside LibriVox keeps noise down;
// the subject scope also catches non-LibriVox audiobook uploads. Both were
// verified live from the phone's network (127 hits for "moby dick" title
// scope; "dune" returns readings archive hosts).
const SCOPES = [
  '(collection:("librivoxaudio" OR "audio_bookporch")) AND title:({q})',
  'mediatype:audio AND subject:("audiobooks" OR "dramatic readings") AND title:({q})',
];

function sanitizeQuery(q) {
  // Solr syntax chars would break the query; drop anything weird.
  return String(q || "").replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();
}

export function archiveSearchParams(query, page = 1, scopeIdx = 0) {
  const q = sanitizeQuery(query);
  if (!q) return null;
  const tpl = SCOPES[Math.min(scopeIdx, SCOPES.length - 1)];
  const rows = 24;
  const start = (Math.max(1, page) - 1) * rows;
  const url =
    "https://archive.org/advancedsearch.php" +
    `?q=${encodeURIComponent(tpl.replace("{q}", q))}` +
    "&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator&fl%5B%5D=year" +
    `&rows=${rows}&start=${start}&sort%5B%5D=identifier&output=json`;
  return { url, rows };
}

// Parse a Solr JSON response → seed items.
export function parseArchiveSearch(json) {
  const docs = (json && json.response && json.response.docs) || [];
  return docs
    .filter((d) => d && d.identifier)
    .map((d) => ({
      identifier: d.identifier,
      title: String(d.title || "").split(" / ")[0].trim(), // strip " / read by X" tails
      creator: d.creator && !/^(various|unknown)$/i.test(String(d.creator)) ? String(d.creator) : null,
      year: d.year || null,
    }));
}

// Relevance guard for the broad scope: archive's title: operator leaks
// full-text matches ("Defragmentation" for query "project hail mary").
// Keep only items whose title shares ≥half the query words.
export function titleOverlap(query, title) {
  const qs = sanitizeQuery(query).toLowerCase().split(" ").filter(Boolean);
  const ts = " " + sanitizeQuery(title).toLowerCase() + " ";
  if (!qs.length) return true;
  let hits = 0;
  for (const w of qs) if (ts.includes(` ${w} `) || ts.includes(` ${w}`)) hits++;
  return hits >= Math.max(1, Math.ceil(qs.length / 2));
}

function naturalName(a, b) {
  return String(a).localeCompare(String(b), "en", { numeric: true, sensitivity: "base" });
}

export function archiveDownloadUrl(identifier, fileName) {
  return `https://archive.org/download/${identifier}/${String(fileName).split("/").map(encodeURIComponent).join("/")}`;
}

// Expand one search seed into a playable item: fetch its file list, keep the
// audio files (single-file M4B wins over a loose chapter set), build direct
// stream/download URLs. Returns null when the item holds no audio we can play.
export async function expandArchiveItem(seed) {
  if (!seed || !seed.identifier) return null;
  const cached = metaCache.get(seed.identifier);
  if (cached !== undefined) return cached ? rebuildItem(seed, cached) : null;

  let json = null;
  try {
    json = await limitAr(withRetrySafe)(`https://archive.org/metadata/${encodeURIComponent(seed.identifier)}`);
  } catch (_) {
    json = null;
  }
  const files = json && json.files;
  metaCache.set(seed.identifier, json || null);
  if (!files || !files.length) return null;
  return rebuildItem(seed, json);
}

async function withRetrySafe(url) {
  return withRetry(() => fetchJson(url, { timeoutMs: 12000 }), { retries: 1, baseDelayMs: 400 });
}

function rebuildItem(seed, meta) {
  const all = (meta.files || []).filter((f) => f && f.name && AUD_EXT.test(f.name) && !/_(ads|slaunch|lame|log|txt)/i.test(f.name));
  if (!all.length) return null;
  // A single M4B means one book file with embedded chapters — always prefer it.
  const single = all.filter((f) => SINGLE_FILE_EXT.test(f.name));
  const take = single.length ? single : all;
  const nameOf = (f) => f.name;
  const files = take
    .slice()
    .sort((a, b) => naturalName(nameOf(a), nameOf(b)))
    .map((f) => ({
      name: f.name,
      url: archiveDownloadUrl(seed.identifier, f.name),
      size: Number(f.size) || 0,
    }));
  if (!files.length) return null;
  const firstExt = (files[0].name.match(/\.([a-z0-9]+)$/i) || [])[1] || "mp3";
  const title = seed.title || seed.identifier;
  const name = seed.creator ? `${title} - ${seed.creator}` : title;
  return {
    name,
    archiveId: seed.identifier,
    size: files.reduce((s, f) => s + (f.size || 0), 0),
    format: firstExt.toUpperCase(),
    bitrate: null,
    files,
  };
}

// Search one or both scopes with the relevance filter. Returns item-shaped
// torrents: { name, archiveId, files[], format, size }.
export async function searchArchiveOrg(settings, query, page = 1, { wantPlay = true } = {}) {
  const seen = new Set();
  let seeds = [];
  for (let scope = 0; scope < SCOPES.length && seeds.length < 8; scope++) {
    const p = archiveSearchParams(query, page, scope);
    if (!p) return [];
    let json = searchCache.get(p.url);
    if (json === undefined) {
      try {
        json = await limitAr(fetchJson)(p.url, { timeoutMs: 12000 });
      } catch (_) {
        json = null;
      }
      searchCache.set(p.url, json || null);
    }
    if (!json) {
      if (scope === 0) throw new Error("Archive.org is unreachable from this network.");
      continue;
    }
    for (const d of parseArchiveSearch(json)) {
      if (titleOverlap(query, d.title) && !seen.has(d.identifier)) {
        seen.add(d.identifier);
        seeds.push(d);
      }
    }
    if (!seeds.length && scope === 0) continue; // precise scope empty → try broad
    break;
  }
  if (!seeds.length) return [];
  if (!wantPlay) return seeds;

  const settled = await Promise.allSettled(seeds.map((s) => expandArchiveItem(s)));
  return settled.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
}

// Health probe: can this network reach archive.org at all?
export async function probeArchiveOrg() {
  try {
    const j = await fetchJson("https://archive.org/advancedsearch.php?q=collection%3A%22librivoxaudio%22&rows=1&fl%5B%5D=identifier&output=json", { timeoutMs: 6000 });
    return !!(j && j.response);
  } catch (_) {
    return false;
  }
}
