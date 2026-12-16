// src/sessions.js — per-session listening log on top of the day totals in
// stats.js. Every start/stop of a book becomes one session record, which is
// what lets the app notice "you fell asleep", show a book's listening
// history, estimate pace ("ends Mon 12:01") and draw the weekday×hour heat
// map. Fully local; ring-buffered like the day stats.
import { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

const KEY = "bustaudio_sessions";
const MAX_SESSIONS = 400; // ≈ months of nightly sessions
const FLUSH_MS = 30_000;
const MIN_SESSION_SECONDS = 60; // a one-second blip is not a session

// Session: { bookId, startAt, endAt, startPos, endPos, playedSec, rate, device }
let store = { sessions: [] };
let loaded = null;
let dirty = false;
const listeners = new Set();

async function read() {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && Array.isArray(parsed.sessions)) {
      store = { sessions: parsed.sessions.filter(isSession).slice(-MAX_SESSIONS) };
    }
  } catch (_) {
    /* keep what we have */
  }
  return store;
}

export function isSession(s) {
  return (
    s &&
    typeof s.bookId === "string" &&
    Number.isFinite(s.startAt) &&
    Number.isFinite(s.endAt) &&
    s.endAt >= s.startAt &&
    Number.isFinite(s.playedSec) &&
    s.playedSec >= 0
  );
}

function notify() {
  listeners.forEach((l) => l());
}

async function persist() {
  if (!dirty) return;
  dirty = false;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(store));
  } catch (_) {
    /* next flush retries */
  }
}

// ---- recording ----------------------------------------------------------------
// Fed by PlaybackSession snapshots: a session spans one play→stop stretch of
// one book. positionSeconds is per-part; we track per-part positions.
let current = null; // { bookId, startAt, lastAt, startPos, endPos, playedSec, rate }

function closeCurrent(atMs) {
  if (!current) return;
  const s = current;
  current = null;
  const played = Math.round(s.playedSec);
  if (played >= MIN_SESSION_SECONDS) {
    store.sessions.push({
      bookId: s.bookId,
      startAt: Math.round(s.startAt),
      endAt: Math.round(atMs),
      startPos: Math.round(s.startPos),
      startTrack: Math.round(s.startTrack || 0),
      endPos: Math.round(s.endPos),
      playedSec: played,
      rate: s.rate || 1,
      device: s.device || "",
    });
    if (store.sessions.length > MAX_SESSIONS) store.sessions.splice(0, store.sessions.length - MAX_SESSIONS);
    dirty = true;
    persist();
    notify();
  }
}

// snapshot: the playback session snapshot ({ status, book, positionSeconds,
// rate, activeTrackIndex }) plus a device label.
export function observe(snapshot, nowMs = Date.now(), device = "") {
  const playing = snapshot.status === "playing" && snapshot.book;
  if (playing) {
    if (!current || current.bookId !== snapshot.book.id) {
      closeCurrent(nowMs);
      current = {
        bookId: snapshot.book.id,
        startAt: nowMs,
        lastAt: nowMs,
        startPos: snapshot.positionSeconds || 0,
        startTrack: snapshot.activeTrackIndex || 0,
        endPos: snapshot.positionSeconds || 0,
        playedSec: 0,
        rate: snapshot.rate || 1,
        device,
      };
    }
    const dt = Math.min(30, (nowMs - current.lastAt) / 1000); // JS may have been frozen
    if (dt > 0) {
      current.playedSec += dt;
      current.endPos = snapshot.positionSeconds || current.endPos;
      current.rate = snapshot.rate || current.rate;
    }
    current.lastAt = nowMs;
  } else if (current) {
    // Paused/stopped/closed/switched: the session ends here.
    closeCurrent(nowMs);
  }
}

export function stopRecording(nowMs = Date.now()) {
  closeCurrent(nowMs);
}

export function initSessions() {
  if (!loaded) loaded = read().then(notify);
  return loaded;
}

// Periodic flush so a killed app loses at most ~30 s of the current session.
const flushTimer = setInterval(persist, FLUSH_MS);
if (flushTimer && flushTimer.unref) flushTimer.unref(); // don't hold test runners

// Test seam: the store is a module singleton; suites reset it between cases.
export function __reset() {
  store = { sessions: [] };
  current = null;
  dirty = false;
  loaded = Promise.resolve();
}

// ---- queries ------------------------------------------------------------------
export async function loadSessions() {
  await (loaded || initSessions());
  return store.sessions.slice();
}

export function useSessions() {
  const [list, setList] = useState(store.sessions);
  useEffect(() => {
    const bump = () => setList(store.sessions.slice());
    listeners.add(bump);
    initSessions().then(bump);
    return () => listeners.delete(bump);
  }, []);
  return list;
}

export function sessionsFor(sessions, bookId) {
  return sessions.filter((s) => s.bookId === bookId);
}

export function lastSession(sessions, bookId) {
  for (let i = sessions.length - 1; i >= 0; i--) if (sessions[i].bookId === bookId) return sessions[i];
  return null;
}

// "Fell asleep?" — the user opens the app the morning after a long evening
// session of the SAME book that they never came back from. Returns the session
// worth rewinding to, or null.
export function fellAsleepCandidate({ sessions, bookId, nowMs, minPlayedSec = 15 * 60, gapMs = 3 * 3600_000 }) {
  const s = lastSession(sessions, bookId);
  if (!s || s.playedSec < minPlayedSec) return null;
  const ended = Number.isFinite(s.endAt) ? s.endAt : s.startAt + s.playedSec * 1000;
  const gap = nowMs - ended;
  if (gap < gapMs) return null; // still the same sitting
  const startH = new Date(s.startAt).getHours();
  const nowH = new Date(nowMs).getHours();
  const startedAtNight = startH >= 21 || startH < 5;
  const morningNow = nowH >= 5 && nowH <= 11;
  // Either a night session reopened later, or any long session dropped for a
  // whole day+ — rewinding a bit beats re-hearing nothing.
  if (!startedAtNight && gap < 20 * 3600_000) return null;
  if (startedAtNight && !morningNow && gap < 20 * 3600_000) return null;
  // Ended far into the session (fell deep asleep mid-chapter)?
  if (s.playedSec < 4 * 60 && s.playedSec < minPlayedSec) return null;
  return s;
}

// Average daily listening over the last `days` — the pace behind "ends Mon".
export function dailyPaceSec(sessions, nowMs = Date.now(), days = 14) {
  const from = nowMs - days * 24 * 3600_000;
  let total = 0;
  let listenedDays = new Set();
  for (const s of sessions) {
    if (s.endAt < from) continue;
    total += s.playedSec;
    listenedDays.add(new Date(s.startAt).toDateString());
  }
  if (!listenedDays.size) return 0;
  return total / Math.max(1, Math.min(days, listenedDays.size + Math.floor(days / 3)));
}

// When will this book end? remainingSec at current rate, given daily pace
// seconds (0 = "if you keep listening now"). Returns { label, atMs|null }.
export function finishEstimate({ remainingSec, rate = 1, paceSec = 0, nowMs = Date.now(), hourFmt }) {
  const fmt = hourFmt || defaultHour;
  const wall = remainingSec / Math.max(0.25, rate);
  if (wall <= 0) return { label: "ends now", atMs: nowMs };
  if (!paceSec) {
    const at = nowMs + wall * 1000;
    const sameDay = new Date(at).getDate() === new Date(nowMs).getDate();
    return { label: sameDay ? `ends ${fmt(at)}` : `ends in ${hoursLabel(wall)}`, atMs: at };
  }
  const days = wall / paceSec;
  if (days <= 1.2) {
    return { label: `ends ${weekdayShort(nowMs + Math.min(wall, paceSec) * 1000)}`, atMs: nowMs + wall * 1000 };
  }
  const at = nowMs + days * 24 * 3600_000;
  return { label: `done by ${weekdayShort(at)}`, atMs: at };
}

// Weekday × hour buckets for the stats heat map: [7][6] of seconds,
// hours grouped in 4-hour bands (0-4, 4-8, …, 20-24), Monday first.
export function weekdayHourHeat(sessions, nowMs = Date.now(), days = 91) {
  const grid = Array.from({ length: 7 }, () => [0, 0, 0, 0, 0, 0]);
  const from = nowMs - days * 24 * 3600_000;
  for (const s of sessions) {
    if (s.endAt < from) continue;
    const d = new Date(s.startAt);
    const dow = (d.getDay() + 6) % 7; // Mon=0
    grid[dow][Math.min(5, Math.floor(d.getHours() / 4))] += s.playedSec;
  }
  return grid;
}

// "Year in review" — the swipeable deck data, all local.
export function yearReview({ sessions, books = {}, year, nowMs = Date.now() }) {
  const y = year ?? new Date(nowMs).getFullYear();
  const inYear = sessions.filter((s) => new Date(s.startAt).getFullYear() === y);
  const hours = inYear.reduce((a, s) => a + s.playedSec, 0) / 3600;
  const perBook = {};
  const perDay = {};
  for (const s of inYear) {
    perBook[s.bookId] = (perBook[s.bookId] || 0) + s.playedSec;
    const k = new Date(s.startAt).toDateString();
    perDay[k] = (perDay[k] || 0) + s.playedSec;
  }
  const topId = Object.keys(perBook).sort((a, b) => perBook[b] - perBook[a])[0] || null;
  const longestId = inYear.length
    ? inYear.reduce((a, b) => (b.playedSec > a.playedSec ? b : a)).bookId
    : null;
  const prev = sessions.filter((s) => new Date(s.startAt).getFullYear() === y - 1);
  const prevHours = prev.reduce((a, s) => a + s.playedSec, 0) / 3600;
  // streaks of consecutive listened days
  const dayKeys = Object.keys(perDay).sort();
  let streak = 0;
  let best = 0;
  for (let i = 0; i < dayKeys.length; i++) {
    const prevDay = i ? new Date(dayKeys[i - 1]).getTime() : 0;
    const cur = new Date(dayKeys[i]).getTime();
    streak = prevDay && cur - prevDay <= 86400_000 * 1.5 ? streak + 1 : 1;
    best = Math.max(best, streak);
  }
  const finished = Object.entries(perBook).filter(([id]) => books[id] && books[id].progress && books[id].progress.completed).length;
  return {
    year: y,
    hours,
    prevHours,
    sessions: inYear.length,
    days: dayKeys.length,
    bestStreak: best,
    topBookId: topId,
    topBookTitle: (topId && books[topId] && books[topId].title) || null,
    longestBookId: longestId,
    booksStarted: Object.keys(perBook).length,
    booksFinished: finished,
  };
}

// undo-jump memory: remember where you were before any big position change.
export function createJumpMemory(max = 5) {
  let jumps = [];
  return {
    before(fromSec, atMs = Date.now()) {
      if (!(fromSec >= 0)) return;
      jumps.push({ from: Math.round(fromSec), at: atMs });
      if (jumps.length > max) jumps = jumps.slice(-max);
    },
    latest(withinMs = 60_000, nowMs = Date.now()) {
      const j = jumps[jumps.length - 1];
      return j && nowMs - j.at <= withinMs ? j : null;
    },
    take() {
      const j = jumps.pop();
      return j || null;
    },
    size: () => jumps.length,
  };
}

// ---- formatting helpers ---------------------------------------------------------
function defaultHour(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function hoursLabel(sec) {
  const h = Math.round(sec / 360) / 10;
  return h >= 1.5 ? `${Math.round(h)} h` : `${Math.max(1, Math.round(sec / 60))} min`;
}
function weekdayShort(ms) {
  return new Date(ms).toLocaleDateString(undefined, { weekday: "short" });
}
