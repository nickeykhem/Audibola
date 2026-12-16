// src/alignment.js — map whisper's timestamped words onto known book text.
// The transcript is never trusted for WHAT the text says (we have the ebook);
// it is only trusted for WHEN. Two-pointer walk with bounded lookahead,
// tolerant of whisper's contractions, casing and the odd hallucinated repeat.
// Pure — jest tests cover it without native code.

export function normWord(w) {
  return String(w || "")
    .toLowerCase()
    .replace(/[’'`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

// Tokenize the book text into word spans (char offsets into `text`).
export function textTokens(text) {
  const out = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
  let m;
  while ((m = re.exec(text))) {
    const norm = normWord(m[0]);
    if (norm) out.push({ norm, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

// words: [[" word", t0ms, t1ms], ...] straight from the native module
// (or already-parsed {w,t0,t1} objects). Returns one entry per matched TEXT
// token: [{start, end, t0, t1}] sorted by start, plus coverage stats.
export function alignWords(words, text, opts = {}) {
  const lookahead = opts.lookahead || 45;
  const toks = textTokens(text);
  const ws = (words || [])
    .map((w) => (Array.isArray(w) ? { w: w[0], t0: w[1], t1: w[2] } : w))
    .map((w) => ({ norm: normWord(w.w), t0: w.t0, t1: w.t1 }))
    .filter((w) => w.norm);
  const out = [];
  let ti = 0;
  let skipped = 0;
  for (const w of ws) {
    if (ti >= toks.length) break;
    // Scan forward for this spoken word within the lookahead window.
    let found = -1;
    for (let k = ti; k < Math.min(toks.length, ti + lookahead); k++) {
      if (toks[k].norm === w.norm) { found = k; break; }
    }
    if (found === -1) {
      // Whisper occasionally splits/merges; try a two-word join once.
      if (ti + 1 < toks.length && ti + 1 < ti + lookahead && toks[ti].norm + toks[ti + 1].norm === w.norm) {
        found = ti + 1;
      }
      if (found === -1) { skipped++; continue; }
    }
    out.push({ start: toks[found].start, end: toks[found].end, t0: w.t0, t1: w.t1 });
    if (found > ti) skipped += found - ti; // text tokens the audio skipped (headings)
    ti = found + 1;
  }
  return {
    marks: out,
    coverage: out.length / Math.max(1, ws.length), // of SPOKEN words that found text
    textCoverage: out.length / Math.max(1, toks.length), // of TEXT words that got times
    skipped,
  };
}

// The highlighted span at a given time: binary search the marks.
export function activeMark(marks, tMs) {
  if (!marks || !marks.length) return null;
  let lo = 0;
  let hi = marks.length - 1;
  if (tMs < marks[0].t0 - 2500 || tMs > marks[hi].t1 + 2500) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (marks[mid].t0 <= tMs + 200) lo = mid;
    else hi = mid - 1;
  }
  // If we drifted far past this word (long gap), no highlight.
  if (tMs > marks[lo].t1 + 6000) return null;
  return marks[lo];
}

// Expand a word mark to its enclosing sentence (cheap rule: scan out to
// sentence-ending punctuation or a ~180 char radius).
export function sentenceSpan(text, mark) {
  const STOP = /[.!?\u201d"\u2019:]$/;
  let s = mark.start;
  let e = mark.end;
  while (s > 0 && mark.start - s < 220 && !STOP.test(text.slice(Math.max(0, s - 2), s))) s--;
  while (e < text.length && e - mark.end < 320 && !STOP.test(text.slice(e - 1, e))) e++;
  return { start: Math.max(0, s), end: Math.min(text.length, e) };
}

// Split absolute marks into per-page ranges so the renderer can slice each
// page's string around them. pageOffsets: [{index, start, end}] global char
// ranges of each page inside `text`. Returns map pageIndex -> [{start,end,t0,t1}]
// with page-LOCAL offsets.
export function marksPerPage(marks, pageOffsets) {
  const byPage = {};
  let pi = 0;
  for (const m of marks) {
    while (pi < pageOffsets.length && m.start >= pageOffsets[pi].end) pi++;
    if (pi >= pageOffsets.length) break;
    const pg = pageOffsets[pi];
    if (m.start >= pg.start) {
      const loc = {
        start: m.start - pg.start,
        end: Math.min(m.end, pg.end) - pg.start,
        t0: m.t0,
        t1: m.t1,
      };
      (byPage[pg.index] = byPage[pg.index] || []).push(loc);
    }
  }
  return byPage;
}
