// src/solo/torbox.js — TorBox API client, running on-device with the user's
// key from SecureStore. Port of the addon's torbox.js (magnet/infohash paths;
// the Jackett .torrent-file upload path is not needed for a solo app).
import { pLimit } from "./cache";

const API_BASE = "https://api.torbox.app/v1/api";
const limitRequestDl = pLimit(6);

const AUDIO_EXTENSIONS = [
  ".mp3", ".mp4", ".m4a", ".m4b", ".m4p", ".flac", ".ogg", ".opus",
  ".aac", ".wav", ".wma", ".alac", ".aiff", ".ape",
];

export function isAudioFile(name) {
  const lower = (name || "").toLowerCase();
  return AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function webReadyForFile(name) {
  const lower = (name || "").toLowerCase();
  return [".mp3", ".m4a", ".aac", ".wav", ".ogg", ".opus"].some((ext) => lower.endsWith(ext));
}

export function infohashFromMagnet(magnet) {
  if (!magnet) return null;
  const m = magnet.match(/xt=urn:btih:([0-9a-zA-Z]+)/i);
  return m ? m[1].toLowerCase() : null;
}

const FALLBACK_TRACKERS = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.demonii.com:1337/announce",
  "udp://tracker.openbittorrent.com:6969/announce",
  "udp://exodus.desync.com:6969/announce",
];

export function magnetFromInfohash(infohash, name) {
  const dn = name ? `&dn=${encodeURIComponent(name)}` : "";
  const tr = FALLBACK_TRACKERS.map((t) => `&tr=${encodeURIComponent(t)}`).join("");
  return `magnet:?xt=urn:btih:${infohash}${dn}${tr}`;
}

async function tb(path, apiKey, { method = "GET", body, query } = {}) {
  let url = API_BASE + path;
  if (query) {
    const pairs = Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    if (pairs.length) url += "?" + pairs.join("&");
  }
  const res = await fetch(url, {
    method,
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
    body,
  });
  const json = await res.json().catch(() => null);
  if (!json) throw new Error(`TorBox returned non-JSON (HTTP ${res.status})`);
  return json; // { success, error, detail, data }
}

export async function checkCachedMany(apiKey, hashes) {
  const cached = new Set();
  const uniq = [...new Set((hashes || []).map((h) => String(h).toLowerCase()))];
  for (let i = 0; i < uniq.length; i += 50) {
    const part = uniq.slice(i, i + 50);
    try {
      const json = await tb("/torrents/checkcached", apiKey, {
        query: { hash: part.join(","), format: "object", list_files: "false" },
      });
      if (json && json.success && json.data && typeof json.data === "object") {
        for (const k of Object.keys(json.data)) cached.add(k.toLowerCase());
      }
    } catch (_) {
      /* cache status is non-critical */
    }
  }
  return cached;
}

// The set of info-hashes already inside the TorBox account — the shared
// download ledger every device on the account can see. Paginates /downloads/
// until a short page (or a safety cap); lowercase hex, always.
export async function listAccountHashes(apiKey, { maxPages = 10 } = {}) {
  const hashes = new Set();
  if (!apiKey) return hashes;
  for (let page = 1; page <= maxPages; page++) {
    const json = await tb("/downloads/", apiKey, { query: { page, limit: 100 } });
    const torrents = (json && json.data && json.data.torrents) || [];
    for (const t of torrents) if (t && t.info_hash) hashes.add(String(t.info_hash).toLowerCase());
    if (torrents.length < 100) break;
  }
  return hashes;
}

export async function validateKey(apiKey) {
  try {
    const json = await tb("/torrents/mylist", apiKey, { query: { limit: 1, bypass_cache: "false" } });
    return !!(json && json.success);
  } catch (_) {
    return false;
  }
}

export async function createTorrent(apiKey, magnet, { addOnlyIfCached = false } = {}) {
  const form = new FormData();
  form.append("magnet", magnet);
  form.append("seed", "1");
  if (addOnlyIfCached) form.append("add_only_if_cached", "true");
  const json = await tb("/torrents/createtorrent", apiKey, { method: "POST", body: form });
  if (!json || !json.success) {
    if (json && json.error === "DUPLICATE_ITEM" && json.data) return json.data;
    throw new Error(json && json.detail ? json.detail : "createTorrent failed");
  }
  return json.data;
}

async function getMyList(apiKey, { id } = {}) {
  const json = await tb("/torrents/mylist", apiKey, { query: { bypass_cache: "true", id } });
  if (!json || !json.success) return id !== undefined ? null : [];
  return json.data;
}

function filesReady(t) {
  return t.download_present === true || t.download_finished === true || (Array.isArray(t.files) && t.files.length > 0);
}

function pickByHash(list, hash) {
  const target = hash.toLowerCase();
  const matches = (Array.isArray(list) ? list : []).filter((t) => (t.hash || "").toLowerCase() === target);
  matches.sort((a, b) => (filesReady(b) - filesReady(a)) || ((b.progress || 0) - (a.progress || 0)));
  return matches[0] || null;
}

// ---- same-book ready-copy detection (ported from the server) ----
const NAME_NOISE = new Set([
  "the", "a", "an", "of", "and", "by", "read", "narrated", "unabridged", "abridged", "audiobook", "audiobooks",
  "audio", "book", "mp3", "m4b", "m4a", "aac", "flac", "ogg", "opus", "kbps", "khz", "vbr", "cbr", "retail", "complete",
  "32", "48", "56", "62", "64", "96", "128", "192", "256", "320",
]);
export function nameWords(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .map((w) => w.replace(/^0+(\d)/, "$1"))
    .filter((w) => w && !NAME_NOISE.has(w) && !/^(19|20)\d\d$/.test(w) && !/^\d+(kbps|khz|k)$/.test(w));
}
export function sameBook(itemName, torrentName, parseNameParts) {
  const { title, author } = parseNameParts(itemName);
  const want = nameWords(title);
  if (want.length === 0) return false;
  const have = new Set(nameWords(torrentName));
  if (!want.every((w) => have.has(w))) return false;
  const allowed = new Set([...want, ...nameWords(author)]);
  const extra = [...have].filter((w) => !allowed.has(w));
  return extra.length <= 1 && !extra.some((w) => /^\d+$/.test(w));
}
function readyCopyOf(list, name, hash, parseNameParts) {
  if (!name || !Array.isArray(list)) return null;
  const own = (hash || "").toLowerCase();
  return list.find((t) => filesReady(t) && (t.hash || "").toLowerCase() !== own && sameBook(name, t.name, parseNameParts)) || null;
}

export function waitingStatus(t) {
  const pct = typeof t.progress === "number" ? ` (${Math.round(t.progress * 100)}%)` : "";
  const state = String(t.download_state || "").toLowerCase();
  if (/stalled|no seed/.test(state)) return `Stalled on TorBox${pct}: nobody is sharing this upload right now. Try another search result, or check back later.`;
  if (/meta/.test(state)) return "TorBox is fetching this torrent's details. Try again shortly.";
  if (/queued/.test(state)) return `Queued on TorBox${pct}. It starts when one of your download slots frees up.`;
  if (/paused/.test(state)) return `Paused on TorBox${pct}. Resume it on torbox.app.`;
  if (/error|fail|expired/.test(state)) return `TorBox couldn't download this upload (${t.download_state}). Try another search result.`;
  return `Downloading on TorBox${pct}. Try again shortly.`;
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

async function requestDownloadLink(apiKey, torrentId, fileId) {
  const json = await tb("/torrents/requestdl", null, {
    query: { token: apiKey, torrent_id: torrentId, file_id: fileId, redirect: "false" },
  });
  if (!json || !json.success || !json.data) {
    throw new Error(json && json.detail ? json.detail : "requestdl failed");
  }
  return json.data;
}

// "Find eBook" Pirate-Bay path: ensure the torrent is on TorBox, then return
// a download link for its LARGEST ebook-shaped file ({filename,url,size}).
// Mirrors the Mac port's TorBox.ebookDownload.
export async function ebookFile(apiKey, magnet) {
  const EBOOK_EXT = ["epub", "mobi", "azw3", "lit", "pdb", "fb2", "pdf", "txt"];
  const hash = infohashFromMagnet(magnet);
  let torrent = hash ? pickByHash(await getMyList(apiKey), hash) : null;
  if (!torrent) {
    const added = await createTorrent(apiKey, magnet, { addOnlyIfCached: false });
    if (added && added.torrent_id) torrent = await getMyList(apiKey, { id: added.torrent_id });
    if (!torrent && hash) torrent = pickByHash(await getMyList(apiKey), hash);
  }
  if (!torrent) throw new Error("Queued on TorBox. Try again shortly.");
  if (!filesReady(torrent)) throw new Error(waitingStatus(torrent));
  const files = (torrent.files || []).filter((f) => {
    const n = String(f.name || f.short_name || "").toLowerCase();
    return EBOOK_EXT.includes(n.includes(".") ? n.slice(n.lastIndexOf(".") + 1) : "");
  });
  if (!files.length) throw new Error("No ebook file in this torrent.");
  files.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
  const top = files[0];
  const raw = String(top.short_name || top.name || "book.epub");
  const filename = raw.split("/").pop() || "book.epub";
  const url = await requestDownloadLink(apiKey, String(torrent.id), String(top.id));
  return { filename, url, size: Number(top.size) || 0 };
}

// High-level: ensure the book is on TorBox, then list playable files.
// Returns { ready, status, files: [{filename,url,size}] } — the app contract.
export async function resolveStreams(apiKey, item, { instantOnly = false, forceAdd = false, parseNameParts } = {}) {
  let hash = item.infohash ? String(item.infohash).toLowerCase() : infohashFromMagnet(item.magnet);
  let magnet = item.magnet;
  if (!hash && !magnet) throw new Error("No infohash or magnet for this book");
  if (!magnet && hash) magnet = magnetFromInfohash(hash, item.name);

  const list = await getMyList(apiKey);
  let torrent = hash ? pickByHash(list, hash) : null;

  const copy = !torrent || !filesReady(torrent) ? readyCopyOf(list, item.name, hash, parseNameParts) : null;
  if (copy && (torrent || !(hash && (await checkCachedOne(apiKey, hash).catch(() => false))))) {
    torrent = copy;
  }

  // Instant-only refuses to ASK TorBox to fetch cold torrents — unless the user
  // explicitly overrides for this one book (forceAdd from the "not cached" card).
  if (!torrent && instantOnly && !forceAdd && hash) {
    const cached = await checkCachedOne(apiKey, hash);
    if (!cached) return { ready: false, instantBlocked: true, status: "Not cached on TorBox (instant-only mode).", files: [] };
  }

  if (!torrent) {
    const added = await createTorrent(apiKey, magnet, { addOnlyIfCached: instantOnly && !forceAdd });
    const id = added && added.torrent_id;
    if (id !== undefined && id !== null) torrent = await getMyList(apiKey, { id });
    const knownHash = hash || (added && added.hash && String(added.hash).toLowerCase());
    if (!torrent && knownHash) torrent = pickByHash(await getMyList(apiKey), knownHash);
  }
  if (!torrent) return { ready: false, status: "Queued on TorBox. Try again shortly.", files: [] };

  hash = (torrent.hash || hash || "").toLowerCase();

  if (!filesReady(torrent)) {
    return { ready: false, status: waitingStatus(torrent), files: [] };
  }

  const matched = (torrent.files || [])
    .filter((f) => isAudioFile(f.name || f.short_name))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));

  const resolved = await Promise.all(
    matched.map((file) =>
      limitRequestDl(async () => {
        try {
          return { file, url: await requestDownloadLink(apiKey, torrent.id, file.id) };
        } catch (_) {
          return null;
        }
      })()
    )
  );

  const files = resolved
    .filter(Boolean)
    .map(({ file, url }) => ({
      filename: (file.short_name || file.name || "").split("/").pop(),
      url,
      size: file.size > 0 ? file.size : null,
    }));

  if (files.length === 0) return { ready: false, status: "No audio files found in this torrent.", files: [] };
  return { ready: true, status: "ok", files };
}

async function checkCachedOne(apiKey, hash) {
  const json = await tb("/torrents/checkcached", apiKey, {
    query: { hash: hash.toLowerCase(), format: "object", list_files: "false" },
  });
  return !!(json && json.success && json.data && Object.keys(json.data).length > 0);
}
