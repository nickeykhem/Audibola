// src/api.js — SOLO BUILD: the same public surface as the server-backed app,
// but search/streams/details run ON-DEVICE via src/solo (AudiobookBay scraper
// + TorBox client + cover lookups). No server, no install link.
import { getTorboxKey } from "./solo/settings";
import * as solo from "./solo/engine";

// search(query, page) → [{ id, type, title, author, poster, format, bitrate, size, sizeText, cached }]
export async function search(query, page = 1, onUpdate = null) {
  const q = String(query || "").trim();
  if (!q) return [];
  try {
    const j = await solo.search(q, page, onUpdate);
    return (j && j.results) || [];
  } catch (e) {
    // Preserve the old contract: throw readable messages the UI can surface.
    const msg = (e && e.message) || "";
    throw new Error(
      msg ||
        "Search failed. Check your connection and that your TorBox key is set in Settings."
    );
  }
}

// latest(page) → Discover feed: newest AudiobookBay homepage listings.
export async function latest(page = 1) {
  try {
    const j = await solo.latest(page);
    return (j && j.results) || [];
  } catch (e) {
    throw new Error((e && e.message) || "Couldn't reach any book source.");
  }
}

// shelf() → Discover feed from the user's Goodreads shelf (public widget
// page — no key, no login). Independent host: works while ABB cools down.
export async function shelf() {
  try {
    const j = await solo.shelf();
    return (j && j.results) || [];
  } catch (e) {
    throw new Error((e && e.message) || "Couldn't reach Goodreads.");
  }
}

// getStreams(id) → { ready, status, title, type, format, bitrate, streams:[{title,url,filename,size}] }
export async function getStreams(id, opts = {}) {
  try {
    return await solo.getStreams(id, opts);
  } catch (e) {
    const msg = (e && e.message) || "";
    throw new Error(msg || "TorBox could not prepare this book. Try another result.");
  }
}

// importLink(input) → { results: [one shaped item] }. "Paste a link" flow:
// the user opens the book page in a real browser (bypasses anti-scraper bans)
// and copies its URL — or a magnet. TorBox handles the rest like any result.
export async function importLink(input) {
  try {
    return await solo.importLink(input);
  } catch (e) {
    throw new Error((e && e.message) || "Could not import that link.");
  }
}

// health() — solo: { ok, mode:"solo", torboxKeyValid, abbDomain, instantOnly }
export async function health() {
  return solo.health();
}

// getDetails(id) → { title, description, genre, year, author } (fields may be null)
export async function getDetails(id) {
  try {
    return await solo.getDetails(id);
  } catch (_) {
    return { title: null, description: null, genre: null, year: null, author: null };
  }
}

// Series/similar were server-side Audible lookups. Not ported to solo yet —
// return null so the UI hides those rows (same as an older server's 404 path).
export async function getSeries() {
  return null;
}
export async function getSimilar() {
  return null;
}

// No server to ask for APK updates in solo mode; updates come from GitHub directly.
export async function appVersion() {
  return null;
}

// ---- solo helpers used by Setup/Settings screens ----
export async function isConfigured() {
  return !!(await getTorboxKey());
}
export { saveTorboxKey, saveAbbDomain, saveInstantOnly, getSettings } from "./solo/settings";
export { setChallengeHandler } from "./solo/transport";
