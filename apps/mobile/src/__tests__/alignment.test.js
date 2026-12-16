// src/__tests__/alignment.test.js — whisper-words → book-text alignment.
import { alignWords, activeMark, sentenceSpan, marksPerPage, normWord, textTokens } from "../alignment";

const TEXT =
  "The first swing felt wrong. My shoulder screamed, the sword wobbled, and Master Hare just laughed. " +
  "\"Again,\" he said. \"A thousand times again.\"";

test("normWord strips punctuation and case", () => {
  expect(normWord(" Don't")).toBe("dont");
  expect(normWord("WOBBLED,")).toBe("wobbled");
  expect(normWord("”")).toBe("");
});

test("straight transcript aligns with full coverage and sane times", () => {
  const words = [
    [" The", 0, 200], [" first", 200, 500], [" swing", 500, 900], [" felt", 900, 1100], [" wrong", 1100, 1500],
    [" My", 2000, 2100], [" shoulder", 2100, 2500], [" screamed", 2500, 2900],
  ];
  const r = alignWords(words, TEXT);
  expect(r.marks).toHaveLength(8);
  expect(r.coverage).toBeCloseTo(1);
  expect(TEXT.slice(r.marks[2].start, r.marks[2].end)).toBe("swing");
  expect(r.marks[2].t0).toBe(500);
});

test("casing/contractions/punctuation differences still match", () => {
  const words = [["\"AGAIN,\"", 100, 400], [" he", 400, 600], [" said.", 600, 900]];
  const r = alignWords(words, TEXT);
  expect(r.marks.length).toBe(3);
  expect(TEXT.slice(r.marks[0].start, r.marks[0].end)).toBe("Again");
});

test("hallucinated junk words are skipped, later words still match", () => {
  const words = [
    [" The", 0, 200], [" first", 200, 400],
    [" Thank", 400, 600], [" you", 600, 800], [" very", 800, 1000], [" much", 1000, 1200], // classic whisper tail
    [" swing", 1200, 1600], [" felt", 1600, 1800], [" wrong", 1800, 2100],
  ];
  const r = alignWords(words, TEXT);
  const at = (w) => r.marks.find((m) => TEXT.slice(m.start, m.end) === w);
  expect(at("swing")).toBeTruthy();
  expect(at("wrong").t0).toBe(1800);
});

test("markers out of order after a heading gap don't crash", () => {
  const words = [[" Again", 5000, 5300], [" he", 5300, 5400], [" said", 5400, 5600]];
  const r = alignWords(words, TEXT);
  expect(r.marks.length).toBeGreaterThanOrEqual(2);
});

test("activeMark finds the word at a time and goes quiet in long gaps", () => {
  const words = [[" The", 0, 200], [" first", 200, 500], [" swing", 500, 900]];
  const { marks } = alignWords(words, TEXT);
  expect(activeMark(marks, 600).t0).toBe(500);
  expect(activeMark(marks, 5000)).toBeNull();
  expect(activeMark(marks, -3000)).toBeNull();
});

test("sentenceSpan expands around the mark", () => {
  const words = [[" swing", 100, 300]];
  const { marks } = alignWords(words, TEXT);
  const span = sentenceSpan(TEXT, marks[0]);
  expect(TEXT.slice(span.start, span.end)).toContain("The first swing felt wrong");
});

test("marksPerPage splits global marks into page-local ranges", () => {
  const words = [[" The", 0, 100], [" first", 100, 200], [" shoulder", 300, 400]];
  const { marks } = alignWords(words, TEXT);
  const cut = TEXT.indexOf("My");
  const pages = [{ index: 0, start: 0, end: cut }, { index: 1, start: cut, end: TEXT.length }];
  const byPage = marksPerPage(marks, pages);
  expect(byPage[0]).toHaveLength(2);
  expect(byPage[1]).toHaveLength(1);
  expect(byPage[1][0].start).toBe(3); // "shoulder" sits after "My " on page 1
});

test("textTokens finds every word span in order", () => {
  const toks = textTokens("one two, three");
  expect(toks.map((t) => t.norm)).toEqual(["one", "two", "three"]);
});
