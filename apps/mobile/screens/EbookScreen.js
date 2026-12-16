import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, TextInput, ActivityIndicator, Linking, Modal } from "react-native";
import { useProgress, useActiveMediaItem } from "@rntp/player";
import * as DocumentPicker from "expo-document-picker";
import { theme } from "../src/theme";
import { seekTo, checkpointPlayback } from "../src/player";
import { useScreenPad, useScreenBottomPad } from "../src/layout";
import { useSettings } from "../src/settings";
import { whisperAvailable, ensureSlice, onWordStatus, wordStatus, activeWord } from "../src/wordsync";
import { ChevronIcon } from "../src/icons";
import {
  getEbookFile,
  readEbookMeta,
  searchEbooks,
  downloadEbook,
  browserSearchLinks,
  importEbookFile,
  sanitizeQuery,
  chapterForPage,
  pageForAnchoredPosition,
  positionForAnchoredPage,
  addAnchor,
  loadEbookAnchors,
  saveEbookAnchors,
} from "../src/ebooks";

// "Read along" (4.9.0): the current audiobook's ebook, page-synced to the
// audio (both directions). No ebook yet → this screen becomes the search for
// one (Project Gutenberg, Internet Archive, Pirate Bay via TorBox).
const MANUAL_HOLD_MS = 2500;
const SOURCE_LABELS = { gutenberg: "Project Gutenberg", internetArchive: "Internet Archive", openLibrary: "Open Library", pirateBay: "The Pirate Bay" };

export default function EbookScreen({ nav, params = {} }) {
  const topPad = useScreenPad();
  const bottomPad = useScreenBottomPad();
  const active = useActiveMediaItem();
  const book = params.book || null;
  const bookId = (book && book.id) || (active && active.id) || null;
  const title = (book && book.title) || (active && active.title) || "";
  const progress = useProgress();

  const [state, setState] = useState("loading"); // loading | reader | none | pdf
  const [pages, setPages] = useState([]);
  const [page, setPage] = useState(0);
  const [fontSize, setFontSize] = useState(17);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState(null);
  const [getting, setGetting] = useState(null); // key -> status text
  const [error, setError] = useState("");
  const [chapters, setChapters] = useState([]);
  const [toc, setToc] = useState(false);
  const holdUntil = useRef(0);
  const anchorsRef = useRef([]);
  const saveTimer = useRef(null);

  // ---- word-level read-along (on-device whisper) ----------------------------
  const settings = useSettings();
  const [wsByPage, setWsByPage] = useState(null);
  const [wsStatus, setWsStatus] = useState(wordStatus());
  const wsBusy = useRef(false);
  const wsRange = useRef(null);
  useEffect(() => onWordStatus(setWsStatus), []);
  const audioFile = active && typeof active.uri === "string" && active.uri.startsWith("file:") ? active.uri : null;
  // v1: single-file books only — slice times are book-global, which equals the
  // file clock when there is one file. Multi-part would need a per-part offset.
  const wsAllowed =
    settings.wordSync !== false && whisperAvailable() && state === "reader" && !!audioFile
    && !(book && Array.isArray(book.files) && book.files.length > 1);
  useEffect(() => {
    if (!wsAllowed || !pages.length || wsBusy.current) return undefined;
    if (wsRange.current && wsRange.current.first <= page && page <= wsRange.current.last) return undefined;
    wsBusy.current = true;
    let alive = true;
    ensureSlice({ bookId, pages, pageIdx: page, anchors: anchorsRef.current, duration: progress.duration, filePath: audioFile })
      .then((d) => {
        if (!alive || !d) return;
        wsRange.current = { first: d.first != null ? d.first : page, last: d.last != null ? d.last : page };
        setWsByPage(d.byPage);
      })
      .catch(() => {})
      .finally(() => { wsBusy.current = false; });
    return () => { alive = false; };
  }, [wsAllowed, page, pages.length, progress.duration, audioFile, bookId]); // eslint-disable-line react-hooks/exhaustive-deps
  const liveWord = wsByPage && wsByPage[page] && progress.duration > 0 ? activeWord(wsByPage[page], progress.position) : null;

  function renderPage(pageIdx) {
    const text = pages[pageIdx] || "";
    const ms = wsByPage && wsAllowed ? wsByPage[pageIdx] : null;
    if (!ms || !ms.length) return text;
    const out = [];
    let cur = 0;
    const act = wsByPage[pageIdx] && progress.duration > 0 ? activeWord(wsByPage[pageIdx], progress.position) : null;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      if (m.start > cur) out.push(text.slice(cur, m.start));
      const on = act && act.start === m.start;
      out.push(<Text key={i} style={on ? styles.wsWord : undefined}>{text.slice(m.start, m.end)}</Text>);
      cur = m.end;
    }
    if (cur < text.length) out.push(text.slice(cur));
    return out;
  }

  const loadReader = useCallback(async () => {
    if (!bookId) { setState("none"); return; }
    anchorsRef.current = await loadEbookAnchors(bookId);
    const { pages: parsed, chapters: chs } = await readEbookMeta(bookId).catch(() => ({ pages: null, chapters: [] }));
    if (parsed && parsed.length) {
      setPages(parsed);
      setChapters(chs || []);
      setState("reader");
      const p0 = progress.duration > 0
        ? pageForAnchoredPosition(anchorsRef.current, progress.position, progress.duration, parsed.length)
        : 0;
      setPage(p0);
      return;
    }
    const file = await getEbookFile(bookId).catch(() => null);
    setState(file ? "pdf" : "none");
  }, [bookId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { loadReader(); }, [loadReader]);

  // Follow the audio while it plays (unless the reader just turned a page).
  useEffect(() => {
    if (state !== "reader" || !progress.isPlaying || !(progress.duration > 0)) return;
    if (Date.now() < holdUntil.current) return;
    const p = pageForAnchoredPosition(anchorsRef.current, progress.position, progress.duration, pages.length);
    setPage((prev) => (prev === p ? prev : p));
  }, [progress.position, progress.isPlaying, state, pages.length]);

  // Pressing play means "read along" again — drop the browsing hold.
  useEffect(() => {
    if (progress.isPlaying) holdUntil.current = 0;
  }, [progress.isPlaying]);

  // "Sync to audio": jump the view back to wherever the narrator is.
  function syncToAudio() {
    holdUntil.current = 0;
    if (progress.duration > 0 && pages.length) {
      setPage(pageForAnchoredPosition(anchorsRef.current, progress.position, progress.duration, pages.length));
    }
  }

  async function turnTo(next) {
    if (next < 0 || next >= pages.length) return;
    // Manual navigation is BROWSING: it suspends auto-follow until play
    // resumes or Sync-to-audio is tapped, and only steers the audio while it
    // actually plays (paused page turns never hijack the audio position).
    holdUntil.current = Infinity;
    setPage(next);
    if (progress.isPlaying && progress.duration > 0) {
      const pos = positionForAnchoredPage(anchorsRef.current, next, pages.length, progress.duration);
      // The reader turning a page by hand IS the calibration point.
      anchorsRef.current = addAnchor(anchorsRef.current, pos, next);
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => saveEbookAnchors(bookId, anchorsRef.current), 1200);
      try {
        await seekTo(pos);
        await checkpointPlayback("ebook-sync");
      } catch {
        // player not loaded — page still turns for reading
      }
    }
  }

  async function runSearch(q) {
    const text = String(q || "").trim() || sanitizeQuery(title);
    if (!text) return;
    setSearching(true);
    setError("");
    try {
      const res = await searchEbooks(text);
      setResults(res);
      if (!res.gutenberg.length && !res.internetArchive.length && !res.pirateBay.length) {
        setError("No ebook found there either. Try a shorter title.");
      }
    } finally {
      setSearching(false);
    }
  }

  async function get(hit) {
    setGetting((g) => ({ ...g, [hit.key]: "Queuing…" }));
    try {
      await downloadEbook(hit, bookId, {
        onProgress: ({ phase, frac }) =>
          setGetting((g) => ({ ...g, [hit.key]: phase === "torbox" ? "On TorBox…" : phase === "done" ? "Done" : "Downloading…" })),
      });
      setGetting((g) => {
        const next = { ...g };
        delete next[hit.key];
        return next;
      });
      await loadReader();
    } catch (e) {
      setGetting((g) => ({ ...g, [hit.key]: (e && e.message) || "Failed" }));
    }
  }

  if (!bookId) {
    return (
      <View style={[styles.wrap, { paddingTop: topPad }]}>
        <BackRow nav={nav} />
        <Text style={styles.emptyBig}>Play a book first, then read along.</Text>
      </View>
    );
  }

  if (state === "loading") {
    return (
      <View style={[styles.wrap, { paddingTop: topPad }]}>
        <BackRow nav={nav} />
        <View style={styles.center}><ActivityIndicator color={theme.accent} /></View>
      </View>
    );
  }

  if (state === "reader") {
    return (
      <View style={[styles.wrap, { paddingTop: topPad }]}>
        <View style={styles.headRow}>
          <TouchableOpacity onPress={nav.goBack} style={styles.backRow}>
            <ChevronIcon dir="left" size={18} color={theme.accent} />
            <Text style={styles.back}>Player</Text>
          </TouchableOpacity>
          <Text style={styles.brand} numberOfLines={1}>{title}</Text>
          <View style={styles.headSide}>
            <TouchableOpacity onPress={() => setFontSize((s) => Math.max(14, s - 1))} style={styles.smallBtn}><Text style={styles.smallBtnText}>A−</Text></TouchableOpacity>
            <TouchableOpacity onPress={() => setFontSize((s) => Math.min(24, s + 1))} style={styles.smallBtn}><Text style={styles.smallBtnText}>A+</Text></TouchableOpacity>
          </View>
        </View>

        <View style={styles.pageWrap}>
          <ScrollView style={styles.pageScroll} contentContainerStyle={styles.pageBody}>
            {chapters.length > 0 ? (
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <TouchableOpacity style={styles.chapterLabel} onPress={() => setToc(true)}>
                  <Text style={styles.chapterLabelT} numberOfLines={1}>{chapterForPage(chapters, page) || "Chapters"} ▾</Text>
                </TouchableOpacity>
                {wsAllowed ? (
                  <Text style={styles.wsTag} numberOfLines={1}>
                    {wsStatus.stage === "model" ? `word model ${wsStatus.pct || 0}%…` : wsStatus.stage === "transcribe" ? "listening…" : liveWord ? "words ✓" : "word sync"}
                  </Text>
                ) : null}
              </View>
            ) : null}
            <Text style={[styles.pageText, { fontSize, lineHeight: fontSize * 1.55 }]} selectable>{renderPage(page)}</Text>
          </ScrollView>
          {/* E-reader edges: tap the left/right strip to turn pages. */}
          <TouchableOpacity style={styles.edgeLeft} onPress={() => turnTo(page - 1)} disabled={page === 0} />
          <TouchableOpacity style={styles.edgeRight} onPress={() => turnTo(page + 1)} disabled={page >= pages.length - 1} />
        </View>

        <Modal visible={toc} animationType="slide" onRequestClose={() => setToc(false)}>
          <View style={[styles.wrap, { paddingTop: topPad }]}>
            <View style={styles.headRow}>
              <TouchableOpacity onPress={() => setToc(false)} style={styles.backRow}>
                <ChevronIcon dir="left" size={18} color={theme.accent} />
                <Text style={styles.back}>Back</Text>
              </TouchableOpacity>
              <Text style={styles.brand}>Chapters</Text>
              <View style={styles.headSide} />
            </View>
            <ScrollView style={{ flex: 1 }}>
              {chapters.map((c, i) => {
                const on = c.page <= page && (i === chapters.length - 1 || chapters[i + 1].page > page);
                return (
                  <TouchableOpacity
                    key={`${i}:${c.page}`}
                    style={styles.tocRow}
                    onPress={() => { setToc(false); turnTo(c.page); }}
                  >
                    <Text style={[styles.tocRowT, on && styles.tocRowOn]} numberOfLines={1}>
                      {c.title || `Page ${c.page + 1}`}
                    </Text>
                    <Text style={styles.tocPageT}>{c.page + 1}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        </Modal>

        <View style={[styles.controls, { paddingBottom: 16 + bottomPad }]}>
          <View style={styles.pageRow}>
            <TouchableOpacity style={styles.pageBtn} disabled={page === 0} onPress={() => turnTo(page - 1)}>
              <Text style={[styles.pageBtnText, page === 0 && styles.dim]}>‹ Prev</Text>
            </TouchableOpacity>
            <Text style={styles.pageLabel}>{page + 1} / {pages.length}</Text>
            <TouchableOpacity style={styles.pageBtn} disabled={page >= pages.length - 1} onPress={() => turnTo(page + 1)}>
              <Text style={[styles.pageBtnText, page >= pages.length - 1 && styles.dim]}>Next ›</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.linkRow}>
            <TouchableOpacity style={styles.findLink} onPress={syncToAudio}>
              <Text style={styles.findLinkText}>⇄ Sync to audio</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.findLink}
              onPress={() => { setState("none"); setResults(null); runSearch(""); }}
            >
              <Text style={styles.findLinkText}>Find another edition…</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  }

  async function pickFile() {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: "*/*", copyToCacheDirectory: true });
      if (res.canceled) return;
      const asset = (res.assets || [])[0];
      if (!asset) return;
      await importEbookFile(bookId, asset.uri, asset.name);
      await loadReader();
    } catch (e) {
      setError((e && e.message) || "Couldn't import that file.");
    }
  }

  // "none" | "pdf" — the find-an-ebook screen.
  const sections = results
    ? Object.entries(results).filter(([, rows]) => rows.length)
    : [];
  const browserLinks = browserSearchLinks(title);
  return (
    <View style={[styles.wrap, { paddingTop: topPad }]}>
      <BackRow nav={nav} />
      <Text style={styles.brand}>Find eBook</Text>
      {state === "pdf" ? (
        <Text style={styles.empty}>The PDF for this book is downloaded — in-app PDF reading is coming soon. Grab an epub or txt below to read along now.</Text>
      ) : (
        <Text style={styles.empty}>No ebook for “{title}” yet — it syncs to the audio once you add one.</Text>
      )}
      <View style={styles.searchRow}>
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          placeholder={title}
          placeholderTextColor={theme.dim}
          onSubmitEditing={() => runSearch(query)}
          returnKeyType="search"
        />
        <TouchableOpacity style={styles.searchBtn} onPress={() => runSearch(query)}>
          <Text style={styles.searchBtnText}>{searching ? "…" : "Search"}</Text>
        </TouchableOpacity>
      </View>
      <ScrollView style={styles.results}>
        <View style={styles.browserRow}>
          <TouchableOpacity style={styles.importChip} onPress={pickFile}>
            <Text style={styles.importChipText}>Import file…</Text>
          </TouchableOpacity>
          {browserLinks.map((l) => (
            <TouchableOpacity
              key={l.name}
              style={styles.browserChip}
              onPress={() => Linking.openURL(l.url).catch(() => setError("No browser found."))}
            >
              <Text style={styles.browserChipText}>{l.name} ↗</Text>
            </TouchableOpacity>
          ))}
        </View>
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        {!results && !error ? <Text style={styles.empty}>Project Gutenberg · Internet Archive · Open Library · The Pirate Bay — or use the browser links above and import the file.</Text> : null}
        {sections.map(([source, rows]) => (
          <View key={source}>
            <Text style={styles.sectionHead}>{SOURCE_LABELS[source] || source}</Text>
            {rows.map((hit) => (
              <View key={hit.key} style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle} numberOfLines={2}>{hit.title}</Text>
                  <Text style={styles.rowSub}>
                    {[hit.subtitle, hit.sizeText].filter(Boolean).join(" · ")}
                  </Text>
                </View>
                <TouchableOpacity style={styles.getAction} onPress={() => get(hit)} disabled={!!getting?.[hit.key]}>
                  {getting?.[hit.key] === "Done" || !getting?.[hit.key] ? (
                    <Text style={styles.getActionText}>{getting?.[hit.key] === "Done" ? "✓" : "Get"}</Text>
                  ) : (
                    <Text style={styles.getActionWait}>{getting[hit.key]}</Text>
                  )}
                </TouchableOpacity>
              </View>
            ))}
          </View>
        ))}
        <View style={{ height: 40 }} />
      </ScrollView>
    </View>
  );
}

function BackRow({ nav }) {
  return (
    <TouchableOpacity onPress={nav.goBack} style={styles.backRow}>
      <ChevronIcon dir="left" size={18} color={theme.accent} />
      <Text style={styles.back}>Back</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: 16 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  backRow: { flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 6 },
  back: { color: theme.accent, fontSize: 15, fontWeight: "600" },
  headRow: { flexDirection: "row", alignItems: "center", marginBottom: 4 },
  headSide: { marginLeft: "auto", flexDirection: "row", gap: 6 },
  brand: { color: theme.text, fontSize: 17, fontWeight: "700", flexShrink: 1, marginRight: 8 },
  smallBtn: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, backgroundColor: theme.card },
  smallBtnText: { color: theme.text, fontSize: 12, fontWeight: "700" },
  pageScroll: { flex: 1 },
  pageBody: { paddingVertical: 12 },
  pageText: { color: theme.text },
  controls: { borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 10, paddingBottom: 16 },
  pageRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  pageBtn: { paddingHorizontal: 18, paddingVertical: 8, borderRadius: 10, backgroundColor: theme.card },
  pageBtnText: { color: theme.text, fontSize: 15, fontWeight: "600" },
  dim: { opacity: 0.35 },
  pageLabel: { color: theme.dim, fontSize: 13, fontWeight: "600" },
  findLink: { marginTop: 10, paddingHorizontal: 14 },
  findLinkText: { color: theme.accent, fontSize: 13, fontWeight: "600" },
  linkRow: { flexDirection: "row", justifyContent: "center", alignItems: "center", flexWrap: "wrap" },
  tocRow: { flexDirection: "row", alignItems: "center", paddingVertical: 12, paddingHorizontal: 18, gap: 12, borderBottomWidth: 1, borderBottomColor: theme.border },
  tocRowT: { color: theme.sub, fontSize: 15, flex: 1 },
  tocRowOn: { color: theme.accent, fontWeight: "700" },
  tocPageT: { color: theme.dim, fontSize: 12 },
  empty: { color: theme.dim, fontSize: 14, marginBottom: 10 },
  emptyBig: { color: theme.dim, fontSize: 16, marginTop: 20, textAlign: "center" },
  searchRow: { flexDirection: "row", gap: 8, marginBottom: 10 },
  input: {
    flex: 1, backgroundColor: theme.card, color: theme.text, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 9, fontSize: 15,
  },
  searchBtn: { backgroundColor: theme.accent, borderRadius: 10, paddingHorizontal: 16, justifyContent: "center" },
  searchBtnText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  results: { flex: 1 },
  pageWrap: { flex: 1 },
  wsWord: { backgroundColor: theme.accent, color: "#fff" },
  wsTag: { color: theme.dim, fontSize: 11, alignSelf: "center", flexShrink: 1 },
  edgeLeft: { position: "absolute", left: 0, top: 0, bottom: 0, width: 46 },
  edgeRight: { position: "absolute", right: 0, top: 0, bottom: 0, width: 46 },
  chapterLabel: { alignSelf: "flex-start", marginBottom: 8, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 10, backgroundColor: theme.card },
  chapterLabelT: { color: theme.dim, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6 },
  browserRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 },
  importChip: { backgroundColor: theme.accent, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 7 },
  importChipText: { color: "#fff", fontSize: 13, fontWeight: "800" },
  browserChip: { backgroundColor: theme.card, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 7 },
  browserChipText: { color: theme.text, fontSize: 13, fontWeight: "600" },
  errorText: { color: "#ff6b6b", fontSize: 13, marginBottom: 8 },
  sectionHead: { color: theme.dim, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6, marginTop: 12, marginBottom: 6 },
  row: {
    flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: theme.card,
    borderRadius: 12, padding: 12, marginBottom: 8,
  },
  rowTitle: { color: theme.text, fontSize: 14, fontWeight: "600" },
  rowSub: { color: theme.dim, fontSize: 12, marginTop: 2 },
  getAction: { backgroundColor: theme.accent, borderRadius: 9, paddingHorizontal: 14, paddingVertical: 8, minWidth: 54, alignItems: "center" },
  getActionText: { color: "#fff", fontSize: 13, fontWeight: "800" },
  getActionWait: { color: "#fff", fontSize: 11, fontWeight: "700" },
});
