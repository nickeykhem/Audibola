// src/__tests__/wordsync.test.js — slice math + active-word lookup.
// The native module is absent under jest, so whisperAvailable() is false and
// ensureSlice no-ops; the pure helpers are what we cover here.
import { sliceFor, slicePageRanges, activeWord } from "../wordsync";

const pages = Array.from({ length: 800 }, (_, i) => `page ${i} `.repeat(40).trim());
const duration = 774 * 60; // proportional page↔pos across a 12.9 h book

test("sliceFor covers ~5 pages with lead-in and lead-out", () => {
  const anchors = []; // empty → proportional mapping (page midpoints)
  const mid = (p) => ((p + 0.5) / pages.length) * duration;
  const sl = sliceFor(pages, 100, anchors, duration);
  expect(sl.first).toBe(100);
  expect(sl.last).toBe(104);
  expect(sl.t0).toBeLessThan(mid(100));
  expect(sl.t1).toBeGreaterThan(mid(104));
  expect(sl.t1 - sl.t0).toBeLessThanOrEqual(24 * 60 + 60);
});

test("sliceFor clamps at the book ends", () => {
  const sl = sliceFor(pages, 0, [], duration);
  expect(sl.t0).toBeGreaterThanOrEqual(0);
  expect(sl.t0).toBeLessThan((1 / pages.length) * duration); // still the opening minutes
  const end = sliceFor(pages, 799, [], duration);
  expect(end.last).toBe(799);
  expect(end.t1).toBeLessThanOrEqual(duration);
});

test("slicePageRanges reproduces join offsets", () => {
  const ps = ["alpha beta", "gamma", "delta epsilon"];
  const ranges = slicePageRanges(ps, 0, 2);
  const joined = ps.join("\n\n");
  expect(ranges[1].start).toBe("alpha beta".length + 2);
  expect(joined.slice(ranges[2].start, ranges[2].end)).toBe("delta epsilon");
});

test("activeWord finds by absolute seconds and gaps out", () => {
  const marks = [
    { start: 0, end: 4, t0: 10.0, t1: 10.4 },
    { start: 5, end: 9, t0: 10.4, t1: 10.9 },
    { start: 10, end: 15, t0: 40.0, t1: 40.7 }, // big gap before this
  ];
  expect(activeWord(marks, 10.5).start).toBe(5);
  expect(activeWord(marks, 11.0).start).toBe(5); // inside the +8 s grace after the word
  expect(activeWord(marks, 25.0)).toBeNull(); // deep in the gap → nothing highlighted
  expect(activeWord(marks, 40.3).start).toBe(10);
  expect(activeWord(marks, 4.0)).toBeNull(); // before the window
  expect(activeWord(marks, 60.0)).toBeNull(); // after the window
  expect(activeWord(null, 10)).toBeNull();
});
