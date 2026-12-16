// src/__tests__/sessions.test.js — the listening-intelligence engine.
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  observe,
  stopRecording,
  loadSessions,
  fellAsleepCandidate,
  dailyPaceSec,
  finishEstimate,
  weekdayHourHeat,
  yearReview,
  createJumpMemory,
  sessionsFor,
  __reset,
} from "../sessions";

beforeEach(() => {
  __reset();
  return AsyncStorage.clear();
});

const BOOK = { id: "b1" };
const HOUR = 3600_000;
const MIN = 60_000;

async function playThenPause(stepMs = 5_000) {
  let t = Date.parse("2026-12-01T22:00:00Z");
  observe({ status: "playing", book: BOOK, positionSeconds: 0, rate: 1 }, t);
  for (let i = 0; i < 20; i++) {
    t += stepMs;
    observe({ status: "playing", book: BOOK, positionSeconds: i * stepMs / 1000, rate: 1 }, t);
  }
  t += 1000;
  observe({ status: "paused", book: BOOK, positionSeconds: 95, rate: 1 }, t);
  return t;
}

test("one play→pause stretch becomes one session with real played time", async () => {
  await playThenPause();
  const s = await loadSessions();
  expect(s).toHaveLength(1);
  expect(s[0].bookId).toBe("b1");
  expect(s[0].playedSec).toBeGreaterThanOrEqual(95);
  expect(s[0].playedSec).toBeLessThanOrEqual(120);
  expect(s[0].startPos).toBe(0);
});

test("short blips are not sessions", async () => {
  let t = Date.now();
  observe({ status: "playing", book: BOOK, positionSeconds: 0 }, t);
  t += 10_000;
  observe({ status: "paused", book: BOOK, positionSeconds: 8 }, t);
  expect(await loadSessions()).toHaveLength(0);
});

test("switching books closes the old session", async () => {
  let t = Date.parse("2026-12-01T10:00:00Z");
  observe({ status: "playing", book: BOOK, positionSeconds: 0 }, t);
  for (let i = 0; i < 20; i++) { t += 5_000; observe({ status: "playing", book: BOOK, positionSeconds: i * 5 }, t); }
  t += 5_000;
  observe({ status: "playing", book: { id: "b2" }, positionSeconds: 0 }, t);
  t += 5_000;
  observe({ status: "paused", book: { id: "b2" } }, t);
  stopRecording(t);
  const s = await loadSessions();
  expect(s.map((x) => x.bookId)).toEqual(["b1"]);
});

test("fell-asleep: long night session, back next morning → rewind to its start", () => {
  const start = new Date(2026, 11, 1, 23, 41).getTime();
  const sessions = [{ bookId: "b1", startAt: start, endAt: start + 52 * MIN, startPos: 3600, endPos: 6700, playedSec: 52 * 60 }];
  const now = new Date(2026, 11, 2, 7, 30).getTime();
  const cand = fellAsleepCandidate({ sessions, bookId: "b1", nowMs: now });
  expect(cand).toBeTruthy();
  expect(cand.startPos).toBe(3600);
});

test("fell-asleep: same-sitting gap or short session stays quiet", () => {
  const start = new Date(2026, 11, 1, 23, 0).getTime();
  const base = { bookId: "b1", startAt: start, startPos: 0, endPos: 100, playedSec: 45 * 60 };
  // Reopened 40 minutes later: not the morning after.
  expect(fellAsleepCandidate({ sessions: [base], bookId: "b1", nowMs: start + 40 * MIN })).toBeNull();
  // A 5-minute session never qualifies.
  const short = { ...base, endAt: start + 5 * MIN, playedSec: 5 * 60 };
  expect(fellAsleepCandidate({ sessions: [short], bookId: "b1", nowMs: start + 9 * HOUR })).toBeNull();
});

test("daily pace: only counted days, capped sensibly", () => {
  const now = Date.now();
  const mk = (dayOffset, sec) => ({ bookId: "b", startAt: now - dayOffset * 24 * HOUR, endAt: now - dayOffset * 24 * HOUR + 3600_000, playedSec: sec });
  const sessions = [mk(0, 1800), mk(1, 1800), mk(2, 1800)];
  const pace = dailyPaceSec(sessions, now, 14);
  expect(pace).toBeGreaterThan(0);
  expect(pace).toBeLessThanOrEqual(1800);
});

test("finish estimate: same-day clock time, else pace weekday", () => {
  const now = Date.now();
  const q = finishEstimate({ remainingSec: 40 * 60, rate: 1, paceSec: 0, nowMs: now, hourFmt: () => "23:40" });
  expect(q.label).toBe("ends 23:40");
  const slow = finishEstimate({ remainingSec: 40 * 3600, rate: 1, paceSec: 2 * 3600, nowMs: now });
  expect(slow.label).toMatch(/done by|ends/);
});

test("heat map buckets sessions into weekday × 4-hour bands", () => {
  const tueEarly = new Date(2026, 11, 1, 2, 0).getTime(); // Tuesday 02:00 → band 0
  const sessions = [{ bookId: "b", startAt: tueEarly, endAt: tueEarly + MIN, playedSec: 600 }];
  const grid = weekdayHourHeat(sessions, tueEarly + 2 * DAY, 30);
  expect(grid[1][0]).toBe(600); // index 1 = Tuesday (Mon-first)
});
const DAY = 24 * 3600_000;

test("year review totals hours, streaks and the top book", () => {
  const y = new Date().getFullYear();
  const at = (d, h) => new Date(y, 5, d, h).getTime();
  const sessions = [
    { bookId: "b1", startAt: at(1, 22), endAt: at(1, 23), playedSec: 3600 },
    { bookId: "b1", startAt: at(2, 22), endAt: at(2, 23), playedSec: 3600 },
    { bookId: "b2", startAt: at(3, 8), endAt: at(3, 8, 30), playedSec: 1800 },
  ];
  const r = yearReview({ sessions, books: { b1: { title: "Big" } }, year: y });
  expect(Math.round(r.hours)).toBe(3);
  expect(r.booksStarted).toBe(2);
  expect(r.topBookId).toBe("b1");
  expect(r.bestStreak).toBe(3);
  expect(r.sessions).toBe(3);
});

test("jump memory stacks and expires", () => {
  const m = createJumpMemory(3);
  m.before(100, 1_000);
  m.before(200, 2_000);
  expect(m.latest(50_000, 3_000).from).toBe(200);
  expect(m.latest(500, 9_000)).toBeNull();
  m.take();
  expect(m.size()).toBe(1);
});

test("sessionsFor filters by book", () => {
  const list = [{ bookId: "a" }, { bookId: "b" }, { bookId: "a" }];
  expect(sessionsFor(list, "a")).toHaveLength(2);
});
