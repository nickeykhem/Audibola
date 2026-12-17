// src/wordsync.js — turns local audio + the known ebook text into timed word
// marks, using the native whisper module. Everything runs on-device: the
// ggml model downloads once (~57 MB), each slice of audio is transcribed in
// the background, and the transcript is aligned to the text (alignment.js).
// The transcript never changes what you read — only what gets highlighted.
import { NativeModules, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
// Legacy API only — the SDK 54+ root export is a stub (see downloads.js header).
import * as FileSystem from "expo-file-system/legacy";
import { positionForAnchoredPage } from "./ebooks";
import { alignWords } from "./alignment";

// ---- kill switch (4.9.16) -----------------------------------------------------
// v4.9.13-15 crash on some devices at startup; this switch disables the entire
// whisper path in JS (native lib stays dormant, never dlopen'd) so the same
// build can A/B whether whisper or something else is the culprit. Flip to false
// to re-enable.
const WORDSYNC_ENABLED = false;

// Lazy + guarded access: touching NativeModules for a legacy module at bundle
// import time is not guaranteed safe in bridgeless mode, and a missing module
// must never take the app down (4.9.14 launch-crash suspect #1).
let _native;
function getNative() {
  if (!WORDSYNC_ENABLED) return null;
  if (_native === undefined) {
    try {
      _native = (NativeModules && NativeModules.AudibolaWhisper) || null;
    } catch (_) {
      _native = null;
    }
  }
  return _native;
}
export function wordsyncEnabled() {
  return WORDSYNC_ENABLED;
}
export function whisperAvailable() {
  const n = getNative();
  return Platform.OS === "android" && !!n && typeof n.transcribeFile === "function" && typeof n.loadModel === "function";
}

const MODEL_FILE = "ggml-base-q8_0.bin";
const MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q8_0.bin";
const MODEL_MIN_BYTES = 20_000_000;
const SLICE_PAGES = 5; // pages transcribed per pass
const SLICE_MAX_SECONDS = 14 * 60; // bounds peak memory (~27 MB PCM) on phones

// ---- tiny status bus for the UI chip --------------------------------------
let status = { stage: "idle", pct: 0 }; // idle | model | transcribe | ready | off
const subs = new Set();
export function wordStatus() { return status; }
export function onWordStatus(fn) { subs.add(fn); return () => subs.delete(fn); }
function setStatus(patch) {
  status = { ...status, ...patch };
  subs.forEach((f) => f(status));
}

// ---- model ------------------------------------------------------------------
function modelFileUri() {
  return `${FileSystem.documentDirectory}models/${MODEL_FILE}`;
}

async function ensureModel() {
  const dest = modelFileUri();
  let info = await FileSystem.getInfoAsync(dest);
  if (!(info.exists && info.size > MODEL_MIN_BYTES)) {
    setStatus({ stage: "model", pct: 0 });
    await FileSystem.makeDirectoryAsync(`${FileSystem.documentDirectory}models`, { intermediates: true }).catch(() => {});
    // A stalled/partial .part must never masquerade as the model (size gate).
    const part = `${FileSystem.cacheDirectory}${MODEL_FILE}.part`;
    await FileSystem.deleteFile(part).catch(() => {});
    const res = await FileSystem.downloadAsync(MODEL_URL, part, { cache: false });
    if (!res || res.status !== 200) throw new Error("model download failed");
    info = await FileSystem.getInfoAsync(part);
    if (!info.exists || info.size < MODEL_MIN_BYTES) throw new Error("model download incomplete");
    await FileSystem.deleteFile(dest).catch(() => {});
    await FileSystem.moveAsync({ from: part, to: dest });
  }
  setStatus({ stage: "model", pct: 100 });
  return await getNative().loadModel(stripUri(dest));
}

function stripUri(u) {
  return String(u || "").replace(/^file:\/\//, "");
}

// ---- slicing ------------------------------------------------------------------
// The 5-page window around the reader's position, in AUDIO seconds via the
// same anchor map the page-follow already uses.
export function sliceFor(pages, pageIdx, anchors, duration) {
  const first = Math.max(0, pageIdx);
  const last = Math.min(pages.length - 1, pageIdx + SLICE_PAGES - 1);
  let t0 = positionForAnchoredPage(anchors, first, pages.length, duration);
  let t1 = positionForAnchoredPage(anchors, last + 1 <= pages.length - 1 ? last + 1 : pages.length - 1, pages.length, duration);
  if (last + 1 > pages.length - 1) t1 = duration;
  t0 = Math.max(0, t0 - 20); // lead-in so the first words have context
  t1 = Math.min(duration, Math.max(t1 + 20, t0 + 30));
  if (t1 - t0 > SLICE_MAX_SECONDS) t1 = t0 + SLICE_MAX_SECONDS;
  return { first, last, t0, t1 };
}

// Page char ranges inside the slice text (pages joined by \n\n).
export function slicePageRanges(pages, first, last) {
  const ranges = [];
  let cur = 0;
  for (let i = first; i <= last; i++) {
    const t = pages[i] || "";
    ranges.push({ index: i, start: cur, end: cur + t.length });
    cur += t.length + 2; // \n\n
  }
  return ranges;
}

// ---- cache ------------------------------------------------------------------
const cacheKey = (bookId) => `ws_${bookId}`;

function sig(pages, sl) {
  return `${sl.first}|${sl.last}|${(pages[sl.first] || "").length}|${(pages[sl.last] || "").length}`;
}

async function loadCache(bookId) {
  try {
    const raw = await AsyncStorage.getItem(cacheKey(bookId));
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}

async function saveCache(bookId, data) {
  try { await AsyncStorage.setItem(cacheKey(bookId), JSON.stringify(data)); } catch (_) {}
}

// ---- the one call the reader makes ------------------------------------------
// Returns { byPage: {pageIndex: [{start,end,t0,t1}]}, t0 } with word times as
// ABSOLUTE audio seconds (slice-relative + t0), or null when unavailable.
export async function ensureSlice({ bookId, pages, pageIdx, anchors, duration, filePath, force }) {
  if (!whisperAvailable()) return null;
  const sl = sliceFor(pages, pageIdx, anchors, duration);
  const cached = await loadCache(bookId);
  if (!force && cached && cached.sig === sig(pages, sl) && Math.abs(cached.t0 - sl.t0) < 5) {
    setStatus({ stage: "ready", pct: 100 });
    return cached;
  }
  if (!filePath) return null;
  setStatus({ stage: "transcribe", pct: 0 });
  const loaded = await ensureModel();
  if (!loaded) throw new Error("model failed to load");
  const json = await getNative().transcribeFile(stripUri(filePath), sl.t0, sl.t1, 4, "en");
  let words = [];
  try { words = JSON.parse(json) || []; } catch (_) { words = []; }
  const sliceText = pages.slice(sl.first, sl.last + 1).join("\n\n");
  const { marks, coverage } = alignWords(words, sliceText);
  setStatus({ stage: "ready", pct: 100 });
  if (!marks.length || coverage < 0.35) {
    // Transcript didn't match the text (wrong edition? music bed?). Don't cache junk.
    return { byPage: {}, t0: sl.t0, empty: true };
  }
  const abs = marks.map((m) => ({ ...m, t0: sl.t0 + m.t0 / 1000, t1: sl.t0 + m.t1 / 1000 }));
  const data = { sig: sig(pages, sl), t0: sl.t0, first: sl.first, last: sl.last, byPage: splitPages(abs, slicePageRanges(pages, sl.first, sl.last)) };
  await saveCache(bookId, data);
  return data;
}

function splitPages(abs, ranges) {
  const by = {};
  let ri = 0;
  for (const m of abs) {
    while (ri < ranges.length && m.start >= ranges[ri].end) ri++;
    if (ri >= ranges.length) break;
    const r = ranges[ri];
    if (m.start >= r.start && m.end <= r.end + 1) {
      (by[r.index] = by[r.index] || []).push({ start: m.start - r.start, end: Math.min(m.end, r.end) - r.start, t0: m.t0, t1: m.t1 });
    }
  }
  return by;
}

// The word being spoken at absolute audio-second `sec` on this page's marks,
// or null (outside the transcribed window / long gap).
export function activeWord(marks, sec) {
  if (!marks || !marks.length) return null;
  let lo = 0;
  let hi = marks.length - 1;
  if (sec < marks[0].t0 - 3 || sec > marks[hi].t1 + 3) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (marks[mid].t0 <= sec + 0.2) lo = mid;
    else hi = mid - 1;
  }
  if (sec > marks[lo].t1 + 8) return null;
  return marks[lo];
}
