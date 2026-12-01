import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  View, Text, TextInput, TouchableOpacity, FlatList, ScrollView,
  StyleSheet, ActivityIndicator, Keyboard, useWindowDimensions,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { theme } from "../src/theme";
import { search, latest, shelf as shelfApi, importLink } from "../src/api";
import { getSettings as getSoloSettings } from "../src/solo/settings";
import { formatBytes, formatDuration } from "../src/format";
import { audiobookEstimate } from "../src/playback/progressModel";
import { getLibrary, wantToListen } from "../src/library";
import { continueSeries, seriesNews, becauseYouListened, comingLabel } from "../src/series";
import { showToast } from "../src/toast";
import { useWaiting, stopWaiting, checkWaiting } from "../src/waiting";
import { useDownloads } from "../src/downloadStore";
import { CoverArt, SkeletonRows } from "../src/ui";
import { SearchIcon, CloseIcon, NoteGlyph, ChevronIcon, DownloadIcon, LinkIcon, PlusIcon } from "../src/icons";
import { useScreenPad } from "../src/layout";
import { useSettings, setSetting } from "../src/settings";
import { useListeningStats } from "../src/stats";

const RECENTS_KEY = "bustaudio_recent";
const CATEGORIES = [
  "Fantasy", "Sci-Fi", "Mystery", "Thriller", "Romance",
  "LitRPG", "Biography", "History", "Self-Help", "Horror",
];

// Survives unmount: only the top screen is mounted, so without this the
// search results vanish every time you open a book and come back.
const emptyCache = () => ({ q: "", items: [], searched: false, page: 1, noMore: false });
let cache = emptyCache();

// Discover feed survives unmount the same way results do; refetch past its TTL.
// Two sources: ABB's homepage and (optionally) the user's Goodreads shelf.
// The picked source is module state too, so coming back from a book keeps it.
const emptyFeed = () => ({ items: [], page: 0, ts: 0, err: null });
const feedCaches = { abb: emptyFeed(), gr: emptyFeed() };
// null = nobody picked yet; once settings load, a configured Goodreads
// shelf wins the default slot (ABB is the block-prone index — its failures
// should show covers, not an error card). grConfigured lives at module
// level so loadFeed (a stable useCallback) can see it without stale closures.
let feedSrcSel = null;
let grConfigured = false;
const currentSrc = () => feedSrcSel || (grConfigured ? "gr" : "abb");
export const __resetFeedForTests = () => { feedSrcSel = null; feedCaches.abb = emptyFeed(); feedCaches.gr = emptyFeed(); };
const FEED_TTL = 10 * 60 * 1000;

const RECENT_MAX = 8;
const PAD = 16; // screen side padding — shelves bleed past it
const GRID_GAP = 12;

export default function SearchScreen({ nav, params = {} }) {
  const requestGeneration = useRef(0);
  const [q, setQ] = useState(cache.q);
  const [items, setItems] = useState(cache.items);
  const [busy, setBusy] = useState(false);
  const [busyMore, setBusyMore] = useState(false);
  const [error, setError] = useState(null);
  const [searched, setSearched] = useState(cache.searched);
  const [noMore, setNoMore] = useState(cache.noMore);
  const [owned, setOwned] = useState({}); // library entries by id, for result badges
  const [recents, setRecents] = useState([]);
  const [seriesNext, setSeriesNext] = useState([]); // [{ series, book, owned }] for "Continue the series"
  const [news, setNews] = useState([]); // [{ series, book }] for "New in your series"
  const [because, setBecause] = useState(null); // { because, books } for "Because you listened to…"
  const [feed, setFeed] = useState(() => feedCaches[currentSrc()].items);
  const [feedBusy, setFeedBusy] = useState(false);
  const [feedErr, setFeedErr] = useState(() => feedCaches[currentSrc()].err);
  const [feedPage, setFeedPage] = useState(() => feedCaches[currentSrc()].page);
  const [feedSrc, setFeedSrc] = useState(() => currentSrc());
  const [grOn, setGrOn] = useState(false); // Goodreads configured? (Settings → applies on app restart)
  // "Paste a link" import: browse the site in a browser, bring the book back.
  const [linkText, setLinkText] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [focus, setFocus] = useState(null); // "search" | "link" | null — highlights the input card
  const [checking, setChecking] = useState(false); // "Check now" on the TorBox queue
  const [gridW, setGridW] = useState(0); // measured, so the grid fits split-screen and tablets too
  const downloads = useDownloads();
  const topPad = useScreenPad();
  const { width } = useWindowDimensions();
  const settings = useSettings();
  const stats = useListeningStats();
  // Cached torrents play at once; the rest wait for TorBox to fetch them.
  const instantOnly = !!settings.instantOnly;
  const instantCount = items.filter((it) => it.cached).length;
  const offerInstant = instantCount > 0 && instantCount < items.length;
  // Results in several formats (M4B, MP3…) can be narrowed to one; M4B
  // usually means one file with chapters.
  const [formatPick, setFormatPick] = useState(null);
  const formats = [...new Set(items.map(formatOf).filter(Boolean))];
  const pickedFormat = formats.length > 1 && formats.includes(formatPick) ? formatPick : null;
  const afterInstant = instantOnly ? items.filter((it) => it.cached) : items;
  const shown = pickedFormat ? afterInstant.filter((it) => formatOf(it) === pickedFormat) : afterInstant;
  // Uploads of the same book (same title and author) share one row.
  const groups = groupUploads(shown);
  const [expanded, setExpanded] = useState([]); // group keys showing their other uploads

  useEffect(() => {
    let alive = true;
    (async () => {
      const lib = await getLibrary().catch(() => ({}));
      setOwned(lib);
      try {
        const r = await AsyncStorage.getItem(RECENTS_KEY);
        setRecents(r ? JSON.parse(r) : []);
      } catch (_) {}
      // Last: it may ask the server about a few series.
      const books = Object.values(lib).filter((b) => b && b.type !== "comic");
      const next = await continueSeries(books).catch(() => []);
      if (alive) setSeriesNext(next);
      // What's new in those series (minus what "Continue the series" shows)…
      const shown = new Set(next.map((n) => n.book.title));
      const fresh = await seriesNews(books).catch(() => []);
      if (alive) setNews(fresh.filter((n) => !shown.has(n.book.title)));
      // …and something different.
      const similar = await becauseYouListened(books).catch(() => null);
      if (alive) setBecause(similar);
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => () => {
    requestGeneration.current += 1;
  }, []);

  // Discover feed: newest AudiobookBay listings (page-walkable) or the
  // user's Goodreads shelf (single page; tiles run an ABB search on tap).
  const loadFeed = useCallback(async (page = 1, append = false, src = feedSrcSel) => {
    setFeedBusy(true);
    setFeedErr(null);
    try {
      const items = src === "gr" ? await shelfApi() : await latest(page);
      setFeed((cur) => {
        const base = append ? cur : [];
        const seen = new Set(base.map((b) => b.id));
        const next = [...base, ...items.filter((it) => it && it.id && !seen.has(it.id))];
        feedCaches[src] = { items: next, page, ts: Date.now(), err: null };
        return next;
      });
      setFeedPage(page);
    } catch (e) {
      const msg = (e && e.message) || "Couldn't load the latest books.";
      // A dead end is worse than a detour: with ABB silent (blocked, timed
      // out) and a shelf configured, show the user's own books — Discover
      // still works while the torrent index cools down.
      if (src === "abb" && grConfigured) {
        switchFeed("gr");
        return;
      }
      setFeedErr(msg);
      if (!append) feedCaches[src] = { ...feedCaches[src], err: msg };
    } finally {
      setFeedBusy(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await getSoloSettings();
        if (!alive) return;
        grConfigured = !!(s && s.grUser);
        setGrOn(grConfigured);
      } catch (_) {}
      if (!alive) return;
      const src = (feedSrcSel = feedSrcSel === "gr" && !grConfigured ? "abb" : currentSrc());
      setFeedSrc(src);
      if (!feedCaches[src].items.length || Date.now() - feedCaches[src].ts > FEED_TTL) loadFeed(1, false, src);
    })();
    return () => { alive = false; };
  }, [loadFeed]);

  function switchFeed(src) {
    // Compares module state, not render state: loadFeed's error fallback
    // calls this from a stable useCallback closure that never re-renders.
    if (src === feedSrcSel) return;
    setFeedSrc(src);
    feedSrcSel = src;
    const c = feedCaches[src];
    setFeed(c.items);
    setFeedErr(c.err);
    setFeedPage(c.page);
    if (!c.items.length || Date.now() - c.ts > FEED_TTL) loadFeed(1, false, src);
  }

  async function rememberSearch(query) {
    // Category chips aren't "searches" worth remembering.
    if (CATEGORIES.includes(query)) return;
    const next = [query, ...recents.filter((r) => r.toLowerCase() !== query.toLowerCase())].slice(0, RECENT_MAX);
    setRecents(next);
    AsyncStorage.setItem(RECENTS_KEY, JSON.stringify(next)).catch(() => {});
  }

  function clearRecents() {
    setRecents([]);
    AsyncStorage.removeItem(RECENTS_KEY).catch(() => {});
  }

  const run = useCallback(async (term) => {
    const query = (term != null ? term : q).trim();
    if (!query) return;
    const request = ++requestGeneration.current;
    if (term != null) setQ(term);
    Keyboard.dismiss();
    setBusy(true);
    setBusyMore(false);
    setError(null);
    setSearched(true);
    try {
      // Progressive paint: PirateBay rows show the moment they land; ABB (if
      // it answers at all) merges in below the fold a few seconds later.
      const results = await search(query, 1, (partial) => {
        if (request !== requestGeneration.current) return;
        setItems(partial.results);
        setBusy(false);
      });
      if (request !== requestGeneration.current) return;
      cache = { q: query, items: results, searched: true, page: 1, noMore: results.length === 0 };
      setItems(results);
      setNoMore(results.length === 0);
      if (results.length > 0) rememberSearch(query);
    } catch (e) {
      if (request !== requestGeneration.current) return;
      setError(e.message || "Search failed");
      setItems([]);
    } finally {
      if (request === requestGeneration.current) setBusy(false);
    }
  // rememberSearch only reads recents, which can't change mid-search.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  async function loadMore() {
    const cur = cache;
    if (busyMore || noMore || !cur.q) return;
    const request = ++requestGeneration.current;
    setBusyMore(true);
    try {
      const next = cur.page + 1;
      const more = await search(cur.q, next);
      if (request !== requestGeneration.current) return;
      const seen = new Set(cur.items.map((it) => it.id));
      const fresh = more.filter((it) => !seen.has(it.id));
      const merged = [...cur.items, ...fresh];
      cache = { ...cur, items: merged, page: next, noMore: fresh.length === 0 };
      setItems(merged);
      setNoMore(fresh.length === 0);
    } catch (_) {
      /* keep what we have; the button stays for another try */
    } finally {
      if (request === requestGeneration.current) setBusyMore(false);
    }
  }

  function clearSearch() {
    requestGeneration.current += 1;
    setBusy(false);
    setBusyMore(false);
    setQ(""); setItems([]); setSearched(false); setError(null); setNoMore(false);
    cache = emptyCache();
  }

  const waiting = useWaiting();

  async function addLink() {
    const raw = linkText.trim();
    if (!raw || linkBusy) return;
    setLinkBusy(true);
    try {
      const j = await importLink(raw);
      const it = j && j.results && j.results[0];
      if (!it) throw new Error("Nothing found at that link.");
      setLinkText("");
      nav.navigate("book", { item: it });
    } catch (e) {
      showToast((e && e.message) || "Could not import that link.");
    } finally {
      setLinkBusy(false);
    }
  }

  // Ask TorBox about every queued book now instead of at the next timer tick.
  async function checkNow() {
    if (checking) return;
    setChecking(true);
    try {
      await checkWaiting();
    } catch (_) {
      /* each row keeps its own last status */
    } finally {
      setChecking(false);
    }
  }

  // Opened from a book page's author link: search for that author.
  useEffect(() => {
    // Navigation hands us the query; starting that search is the point of this effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (params.query) run(params.query);
    // Only when a new author arrives — run changes with every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.query]);

  const showHome = !searched && items.length === 0;
  const goal = settings.dailyGoal || 0;
  const todayLine = !stats ? null : [
    goal ? `${formatDuration(stats.today)} of ${goal}m today${stats.today >= goal * 60 ? " ✓" : ""}` : stats.today >= 60 ? `${formatDuration(stats.today)} listened today` : null,
    stats.streak >= 2 ? `${stats.streak}-day streak` : null,
  ].filter(Boolean).join(" · ") || null;
  const saved = wantToListen(Object.values(owned));
  const linkReady = !!linkText.trim() && !linkBusy;
  const dlPct = downloads.length ? Math.round(downloads.reduce((n, d) => n + (d.pct || 0), 0) / downloads.length) : 0;
  const cell = Math.floor(((gridW || width - PAD * 2) - GRID_GAP * 2) / 3); // three covers a row, like the Library grid

  // A horizontally scrolling shelf of covers that bleeds to the screen edges.
  const shelf = (children) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.shelf}>
      {children}
    </ScrollView>
  );

  return (
    <View style={[styles.wrap, { paddingTop: topPad }]}>
      {nav.depth > 1 ? (
        <TouchableOpacity onPress={nav.goBack} style={styles.backRow}>
          <ChevronIcon dir="left" size={18} color={theme.accent} />
          <Text style={styles.back}>Back</Text>
        </TouchableOpacity>
      ) : null}
      {nav.depth > 1 ? (
        <Text style={[styles.brand, styles.header]}>Audibola</Text>
      ) : (
        <View style={styles.header}>
          <Text style={styles.brand}>{greeting(new Date().getHours())}</Text>
          {todayLine ? (
            <TouchableOpacity onPress={() => nav.navigate("stats")} accessibilityRole="button" accessibilityHint="Opens your listening stats">
              <Text style={styles.today}>{todayLine} <Text style={styles.todayMore}>›</Text></Text>
            </TouchableOpacity>
          ) : null}
        </View>
      )}

      {/* One input card, two slim rows: search AudiobookBay, or add a book by link via TorBox.
          Both stay mounted in every state (results restore from the module cache). */}
      <View style={[styles.omni, focus && styles.omniFocus]}>
        <View style={styles.omniRow}>
          <View style={styles.omniIcon}><SearchIcon size={17} color={focus === "search" ? theme.accent : theme.dim} /></View>
          <TextInput
            style={styles.omniInput}
            placeholder="Search audiobooks…"
            placeholderTextColor={theme.dim}
            value={q}
            onChangeText={setQ}
            onSubmitEditing={() => run()}
            onFocus={() => setFocus("search")}
            onBlur={() => setFocus(null)}
            returnKeyType="search"
            autoCorrect={false}
          />
          {searched ? (
            <TouchableOpacity style={styles.clearBtn} onPress={clearSearch} hitSlop={HIT} accessibilityRole="button" accessibilityLabel="Clear search">
              <CloseIcon size={11} color={theme.text} />
            </TouchableOpacity>
          ) : q.trim() ? (
            <TouchableOpacity style={styles.goBtn} onPress={() => run()} accessibilityRole="button" accessibilityLabel="Search">
              <Text style={styles.goTxt}>Go</Text>
            </TouchableOpacity>
          ) : null}
        </View>
        <View style={styles.omniDivider} />
        <View style={styles.omniRow}>
          <View style={styles.omniIcon}><LinkIcon size={18} color={focus === "link" ? theme.accent : theme.dim} /></View>
          <TextInput
            style={styles.omniInput}
            placeholder="Paste a book link, magnet or hash"
            placeholderTextColor={theme.dim}
            value={linkText}
            onChangeText={setLinkText}
            onSubmitEditing={addLink}
            onFocus={() => setFocus("link")}
            onBlur={() => setFocus(null)}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            accessibilityLabel="Link input"
            accessibilityHint="Adds the book to TorBox"
          />
          <TouchableOpacity
            style={[styles.addBtn, !linkReady && !linkBusy && styles.addBtnOff]}
            onPress={addLink}
            disabled={linkBusy || !linkText.trim()}
            hitSlop={HIT}
            accessibilityRole="button"
            accessibilityLabel="Add via TorBox"
            accessibilityState={{ disabled: linkBusy || !linkText.trim(), busy: linkBusy }}
          >
            {linkBusy ? <ActivityIndicator color="#fff" size="small" /> : <PlusIcon size={14} color={linkReady ? "#fff" : theme.dim} />}
          </TouchableOpacity>
        </View>
      </View>
      {focus === "link" || linkText ? (
        <Text style={styles.linkHint}>
          An AudiobookBay book page, a magnet link or a 40-character hash. TorBox fetches it — works even while searching is blocked.
        </Text>
      ) : null}

      {downloads.length > 0 && (
        <TouchableOpacity
          style={styles.dlBanner}
          onPress={() => nav.reset("library")}
          accessibilityRole="button"
          accessibilityLabel={`Downloading ${downloads.length} book${downloads.length > 1 ? "s" : ""}, ${dlPct}%. Opens your library`}
        >
          <View style={styles.iconBadge}><DownloadIcon size={15} color={theme.accent} /></View>
          <View style={{ flex: 1 }}>
            <View style={styles.dlTop}>
              <Text style={styles.dlTxt} numberOfLines={1}>
                Downloading {downloads.length} book{downloads.length > 1 ? "s" : ""} to this phone
              </Text>
              <Text style={styles.dlPct}>{dlPct}%</Text>
            </View>
            <View style={styles.track}><View style={[styles.fill, { width: `${dlPct}%` }]} /></View>
          </View>
          <ChevronIcon dir="right" size={14} color={theme.dim} />
        </TouchableOpacity>
      )}

      {busy ? (
        <SkeletonRows />
      ) : error ? (
        <View style={[styles.group, styles.notice, { marginTop: 6 }]}>
          <View style={styles.noticeHead}>
            <View style={styles.warnDot} />
            <Text style={styles.noticeTitle}>Search didn’t go through</Text>
          </View>
          <Text style={styles.noticeTxt}>PirateBay didn't answer — usually a slow mobile connection. Try again, or find the book in Chrome and paste its AudiobookBay link above: TorBox fetches that one directly.</Text>
          <Text style={styles.noticeErr} numberOfLines={2}>{error}</Text>
          <TouchableOpacity style={styles.accentBtn} onPress={() => run()} accessibilityRole="button">
            <Text style={styles.accentTxt}>Try again</Text>
          </TouchableOpacity>
        </View>
      ) : showHome ? (
        <ScrollView style={styles.bleed} contentContainerStyle={styles.homeContent} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {/* The TorBox queue leads: this is the Download tab. */}
          <SectionHead
            first
            title="On TorBox"
            count={waiting.length}
            action={waiting.length > 0 ? (checking ? "Checking…" : "Check now") : null}
            actionLabel="Check TorBox now"
            onAction={checkNow}
          />
          {waiting.length > 0 ? (
            <View style={styles.group}>
              {waiting.map((w, i) => {
                const st = torboxState(w.status);
                const tone = TONES[st.tone];
                const when = ago(w.checkedAt);
                const moving = st.pct != null && (st.tone === "accent" || st.tone === "dim"); // a bar only while it's progressing
                return (
                  <View key={w.id}>
                    {i > 0 ? <View style={styles.groupSep} /> : null}
                    <View style={styles.qRow}>
                      <TouchableOpacity
                        style={styles.qMain}
                        onPress={() => nav.navigate("book", { item: { id: w.id, title: w.title, author: w.author, poster: w.poster } })}
                        onLongPress={() => stopWaiting(w.id)}
                        accessibilityRole="button"
                        accessibilityLabel={`Open ${w.title}, ${w.status || "queued on TorBox"}`}
                        accessibilityHint="Long-press to stop waiting for it"
                      >
                        <CoverArt uri={w.poster} size={46} radius={8} />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.qTitle} numberOfLines={1}>{w.title}</Text>
                          <View style={styles.qMeta}>
                            <Text style={[styles.statusChip, { color: tone, backgroundColor: `${tone}24` }]}>{st.label}</Text>
                            <Text style={styles.qWhen} numberOfLines={1}>
                              {[moving ? `${st.pct}%` : null, when ? `checked ${when}` : null].filter(Boolean).join(" · ")}
                            </Text>
                          </View>
                          {moving ? (
                            <View style={styles.track}><View style={[styles.fill, { width: `${st.pct}%`, backgroundColor: tone }]} /></View>
                          ) : null}
                          {st.detail ? <Text style={styles.qDetail} numberOfLines={3}>{w.status}</Text> : null}
                        </View>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.qStop}
                        onPress={() => stopWaiting(w.id)}
                        hitSlop={HIT}
                        accessibilityRole="button"
                        accessibilityLabel={`Stop waiting for ${w.title}`}
                      >
                        <CloseIcon size={11} color={theme.dim} />
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}
            </View>
          ) : (
            <View style={[styles.group, styles.emptyQueue]}>
              <View style={styles.iconBadge}><DownloadIcon size={15} color={theme.accent} /></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.emptyTitle}>Nothing on TorBox yet</Text>
                <Text style={styles.emptyTxt}>Paste a book’s link above, or open a search result. It downloads to this phone once TorBox has it.</Text>
              </View>
            </View>
          )}

          {saved.length > 0 && (
            <View>
              <SectionHead title="Want to listen" count={saved.length} />
              {shelf(saved.map((b) => (
                <TouchableOpacity key={b.id} style={styles.shelfCard} onPress={() => nav.navigate("book", { item: b })} accessibilityLabel={`${b.title}, saved for later`}>
                  <CoverArt uri={b.poster} size={SHELF} radius={10} />
                  <Text style={styles.cardTitle} numberOfLines={2}>{b.title}</Text>
                  {b.author ? <Text style={styles.cardMeta} numberOfLines={1}>{b.author}</Text> : null}
                </TouchableOpacity>
              )))}
            </View>
          )}

          {seriesNext.length > 0 && (
            <View>
              <SectionHead title="Continue the series" />
              {shelf(seriesNext.map(({ series, book, owned: copy }) => (
                <TouchableOpacity
                  key={series}
                  style={styles.shelfCard}
                  onPress={() => (copy ? nav.navigate("book", { item: copy }) : run(book.search || book.title))}
                  accessibilityLabel={`Next in ${series}: book ${book.position}, ${book.title}${copy ? ", in your library" : ""}`}
                >
                  <CoverArt uri={book.poster} size={SHELF} radius={10} />
                  <Text style={styles.cardTitle} numberOfLines={2}>{book.title}</Text>
                  <Text style={styles.cardMeta} numberOfLines={1}>{copy ? "In your library" : `${series} #${book.position}`}</Text>
                </TouchableOpacity>
              )))}
            </View>
          )}

          {news.length > 0 && (
            <View>
              <SectionHead title="New in your series" />
              {shelf(news.map(({ series, book }) => (
                <TouchableOpacity
                  key={`${series}:${book.position}`}
                  style={styles.shelfCard}
                  activeOpacity={book.upcoming ? 1 : 0.7}
                  onPress={() => (book.upcoming
                    ? showToast(`“${book.title}” isn't out yet — ${comingLabel(book.released).replace("Coming", "it's due")}.`)
                    : run(book.search || book.title))}
                  accessibilityLabel={`${series} book ${book.position}: ${book.title}, ${book.upcoming ? comingLabel(book.released) : "just released"}`}
                >
                  <View style={book.upcoming && { opacity: 0.6 }}><CoverArt uri={book.poster} size={SHELF} radius={10} /></View>
                  <Text style={styles.cardTitle} numberOfLines={2}>{book.title}</Text>
                  <Text style={[styles.cardMeta, !book.upcoming && { color: theme.good }]} numberOfLines={1}>
                    {book.upcoming ? comingLabel(book.released) : `New · ${series} #${book.position}`}
                  </Text>
                </TouchableOpacity>
              )))}
            </View>
          )}

          {because && (
            <View>
              <SectionHead title={`Because you listened to ${because.because}`} />
              {shelf(because.books.map((book) => (
                <TouchableOpacity
                  key={book.asin || book.title}
                  style={styles.shelfCard}
                  onPress={() => run(book.search || book.title)}
                  accessibilityLabel={`${book.title}${book.author ? ` by ${book.author}` : ""}. Search for it`}
                >
                  <CoverArt uri={book.poster} size={SHELF} radius={10} />
                  <Text style={styles.cardTitle} numberOfLines={2}>{book.title}</Text>
                  <Text style={styles.cardMeta} numberOfLines={1}>
                    {book.kind === "author" ? `More by ${(book.author || "").split(",")[0]}` : book.author || (book.series ? book.series.name : "")}
                  </Text>
                </TouchableOpacity>
              )))}
            </View>
          )}

          {recents.length > 0 && (
            <View>
              <SectionHead title="Recent" action="Clear" actionLabel="Clear recent searches" onAction={clearRecents} />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.chipRow} keyboardShouldPersistTaps="handled">
                {recents.map((r) => (
                  <TouchableOpacity key={r} style={styles.chip} onPress={() => run(r)} accessibilityRole="button" accessibilityLabel={`Search again for ${r}`}>
                    <Text style={styles.chipTxt} numberOfLines={1}>{r}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          )}

          <SectionHead title="Browse" />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.chipRow} keyboardShouldPersistTaps="handled">
            {CATEGORIES.map((c) => (
              <TouchableOpacity key={c} style={styles.chip} onPress={() => run(c)} accessibilityRole="button">
                <Text style={styles.chipTxt}>{c}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {grOn ? (
            <View style={styles.srcRow}>
              {[["abb", "Latest from ABB"], ["gr", "Goodreads shelf"]].map(([k, label]) => (
                <TouchableOpacity
                  key={k}
                  style={[styles.srcChip, feedSrc === k && styles.srcChipOn]}
                  onPress={() => switchFeed(k)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: feedSrc === k }}
                  accessibilityLabel={`Discover feed: ${label}`}
                >
                  <Text style={[styles.srcChipTxt, feedSrc === k && styles.srcChipTxtOn]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : null}
          <SectionHead
            title={feedSrc === "gr" ? "From your shelf" : "Latest additions"}
            action={feed.length > 0 && !feedBusy ? "Refresh" : null}
            actionLabel="Refresh the feed"
            onAction={() => loadFeed(1, false, feedSrc)}
          />
          {feedBusy && feed.length === 0 ? (
            <SkeletonRows count={3} />
          ) : feedErr && feed.length === 0 ? (
            <View style={[styles.group, styles.notice]}>
              <View style={styles.noticeHead}>
                <View style={styles.warnDot} />
                <Text style={styles.noticeTitle}>{feedSrc === "gr" ? "Couldn’t reach Goodreads" : "Couldn’t reach AudiobookBay"}</Text>
              </View>
              <Text style={styles.noticeTxt}>{feedSrc === "gr"
                ? "Check the Goodreads user number in Settings. Switching to “Latest from ABB” keeps the app usable in the meantime."
                : "The site may be blocking the app for a while. Pasting a book link above still works."}</Text>
              <Text style={styles.noticeErr} numberOfLines={2}>{feedErr}</Text>
              <TouchableOpacity style={styles.accentBtn} onPress={() => loadFeed(1)} accessibilityRole="button">
                <Text style={styles.accentTxt}>Try again</Text>
              </TouchableOpacity>
            </View>
          ) : feed.length > 0 ? (
            <View style={styles.feedGrid} onLayout={(e) => setGridW(Math.round(e.nativeEvent.layout.width))}>
              {feed.map((b) => (
                <TouchableOpacity
                  key={b.id}
                  style={{ width: cell }}
                  onPress={() => (feedSrc === "gr" ? run(b.search || b.title) : nav.navigate("book", { item: b }))}
                  accessibilityRole="button"
                  accessibilityLabel={`${b.title}${b.author ? ` by ${b.author}` : ""}${b.cached ? ", instant" : ""}. ${feedSrc === "gr" ? "Searches PirateBay" : "Opens the book"}`}
                >
                  <View>
                    <CoverArt uri={b.poster} size={cell} radius={10} />
                    {b.cached ? <Text style={styles.instantBadge}>⚡</Text> : null}
                  </View>
                  <Text style={styles.cardTitle} numberOfLines={2}>{b.title}</Text>
                  {feedMeta(b) ? <Text style={styles.cardMeta} numberOfLines={1}>{feedMeta(b)}</Text> : null}
                </TouchableOpacity>
              ))}
            </View>
          ) : (
            <View style={styles.emptyBox}>
              <NoteGlyph size={34} color={theme.border} />
              <Text style={styles.hello}>Search for a title or author above, or tap a category to explore.</Text>
            </View>
          )}
          {feed.length > 0 && feedSrc === "abb" ? (
            <TouchableOpacity style={styles.secondaryBtnWide} onPress={() => loadFeed(feedPage + 1, true, "abb")} disabled={feedBusy} accessibilityRole="button">
              {feedBusy ? <ActivityIndicator color={theme.accent} size="small" /> : <Text style={styles.secondaryTxt}>Show more</Text>}
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      ) : (
        <FlatList
          data={groups}
          keyExtractor={(group) => group.key}
          contentContainerStyle={{ paddingBottom: 96 }}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View>
              {items.length > 0 ? (
                <Text style={styles.resultCount}>
                  {groups.length} {groups.length === 1 ? "book" : "books"} for “{cache.q}”
                </Text>
              ) : null}
              {offerInstant || instantOnly || formats.length > 1 ? (
                <View style={styles.filterRow}>
                  {offerInstant || instantOnly ? (
                    <TouchableOpacity
                      style={[styles.filterChip, instantOnly && styles.filterChipActive]}
                      onPress={() => setSetting("instantOnly", !instantOnly)}
                      accessibilityRole="switch"
                      accessibilityState={{ checked: instantOnly }}
                    >
                      <Text style={[styles.filterChipTxt, instantOnly && styles.filterChipTxtActive]}>
                        ⚡ Instant only{instantOnly ? ` · ${instantCount} of ${items.length}` : ` (${instantCount})`}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {formats.length > 1 ? formats.map((format) => (
                    <TouchableOpacity
                      key={format}
                      style={[styles.filterChip, pickedFormat === format && styles.filterChipActive]}
                      onPress={() => setFormatPick(pickedFormat === format ? null : format)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: pickedFormat === format }}
                      accessibilityLabel={`Only ${format}`}
                    >
                      <Text style={[styles.filterChipTxt, pickedFormat === format && styles.filterChipTxtActive]}>{format}</Text>
                    </TouchableOpacity>
                  )) : null}
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <NoteGlyph size={34} color={theme.border} />
              <Text style={styles.hello}>
                {items.length > 0 ? "Nothing here matches these filters." : `No results for “${cache.q}”. Try another spelling or a shorter query.`}
              </Text>
              {items.length > 0 ? (
                <TouchableOpacity style={styles.secondaryBtn} onPress={() => {
                  if (instantOnly) setSetting("instantOnly", false);
                  setFormatPick(null);
                }}>
                  <Text style={styles.secondaryTxt}>Clear filters</Text>
                </TouchableOpacity>
              ) : (
                <Text style={styles.noticeTxt}>Found it in Chrome? Paste its link above.</Text>
              )}
            </View>
          }
          ListFooterComponent={
            items.length > 0 && !noMore ? (
              <TouchableOpacity style={styles.more} onPress={loadMore} disabled={busyMore}>
                {busyMore
                  ? <ActivityIndicator color={theme.accent} size="small" />
                  : <Text style={styles.moreTxt}>Load more</Text>}
              </TouchableOpacity>
            ) : null
          }
          renderItem={({ item: group }) => {
            const open = expanded.includes(group.key);
            const row = (item, other) => (
              <TouchableOpacity
                key={item.id}
                style={[styles.row, other && styles.otherRow]}
                onPress={() => nav.navigate("book", { item })}
              >
                <CoverArt uri={item.poster} size={other ? 40 : 56} radius={other ? 6 : 8} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.title} numberOfLines={2}>{item.title}</Text>
                  {item.author && !other ? <Text style={styles.author} numberOfLines={1}>{item.author}</Text> : null}
                  {libraryBadge(owned[item.id]) ? (
                    <Text style={styles.badge} numberOfLines={1}>{libraryBadge(owned[item.id])}</Text>
                  ) : null}
                  <View style={styles.metaRow}>
                    {item.cached ? <Text style={styles.instantTag}>⚡ Instant</Text> : null}
                    <Text style={[styles.meta, { flexShrink: 1 }]} numberOfLines={1}>
                      {[item.format, item.bitrate, item.sizeText || formatBytes(item.size)].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                </View>
              </TouchableOpacity>
            );
            return (
              <View>
                {row(group.best, false)}
                {group.others.length > 0 ? (
                  <TouchableOpacity
                    style={styles.moreUploads}
                    onPress={() => setExpanded((keys) => (open ? keys.filter((k) => k !== group.key) : [...keys, group.key]))}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open }}
                  >
                    <Text style={styles.moreUploadsTxt}>
                      {open ? "Hide other uploads" : `+${group.others.length} more upload${group.others.length === 1 ? "" : "s"}`}
                    </Text>
                  </TouchableOpacity>
                ) : null}
                {open ? group.others.map((other) => row(other, true)) : null}
              </View>
            );
          }}
        />
      )}
    </View>
  );
}

const HIT = { top: 8, bottom: 8, left: 8, right: 8 };
const SHELF = 104; // cover size on horizontal shelves

// Caps section label with an optional count and a right-aligned text action.
function SectionHead({ title, count, action, actionLabel, onAction, first }) {
  return (
    <View style={[styles.sectionRow, first && { marginTop: 14 }]}>
      <Text style={styles.section} numberOfLines={1} accessibilityRole="header">{title}</Text>
      {count > 0 ? <Text style={styles.count}>{count}</Text> : null}
      <View style={{ flex: 1 }} />
      {action ? (
        <TouchableOpacity onPress={onAction} hitSlop={HIT} accessibilityRole="button" accessibilityLabel={actionLabel || action}>
          <Text style={styles.sectionAction}>{action}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const TONES = { accent: theme.accent, good: theme.good, warn: theme.warn, danger: theme.danger, dim: theme.sub };

// TorBox's status sentence (src/solo/torbox.js waitingStatus, src/waiting.js)
// boiled down to a chip: a word, a tone, the percentage when there is one,
// and whether the full sentence is worth showing (only when it says what to do).
export function torboxState(status) {
  const s = String(status || "");
  const m = s.match(/\((\d{1,3})%\)/);
  const pct = m ? Math.min(100, Number(m[1])) : null;
  if (!s) return { label: "Queued", tone: "dim", pct: null, detail: false };
  if (/short on space/i.test(s)) return { label: "Low space", tone: "warn", pct: null, detail: true };
  if (/^ready/i.test(s)) return { label: "Ready", tone: "good", pct: 100, detail: false };
  if (/stalled/i.test(s)) return { label: "Stalled", tone: "warn", pct, detail: true };
  if (/^paused/i.test(s)) return { label: "Paused", tone: "warn", pct, detail: true };
  if (/couldn't download|no audio files|not cached/i.test(s)) return { label: "Failed", tone: "danger", pct: null, detail: true };
  if (/fetching this torrent's details/i.test(s)) return { label: "Fetching details", tone: "accent", pct: null, detail: false };
  if (/^queued/i.test(s)) return { label: "Queued", tone: "dim", pct, detail: false };
  if (/^downloading/i.test(s)) return { label: "Downloading", tone: "accent", pct, detail: false };
  if (/^waiting/i.test(s)) return { label: "Waiting", tone: "dim", pct, detail: false };
  return { label: "Needs a look", tone: "warn", pct, detail: true };
}

function ago(ms) {
  if (!ms) return null;
  const minutes = Math.floor((Date.now() - ms) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

// Short line under a feed cover: author when the listing has one, else format · size.
function feedMeta(b) {
  return b.author || [b.format, b.sizeText].filter(Boolean).join(" · ") || null;
}

function bookKey(item) {
  const plain = (text) => String(text || "").toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  return `${plain(item.title)}|${plain(item.author)}`;
}

// Several uploads of one book under one row, in the server's order, led by a
// cached (instant) upload when there is one.
function groupUploads(items) {
  const groups = new Map();
  for (const item of items) {
    const key = bookKey(item);
    const group = groups.get(key);
    if (group) group.others.push(item);
    else groups.set(key, { key, best: item, others: [] });
  }
  for (const group of groups.values()) {
    const i = group.best.cached ? -1 : group.others.findIndex((o) => o.cached);
    if (i >= 0) {
      const [instant] = group.others.splice(i, 1);
      group.others.unshift(group.best);
      group.best = instant;
    }
  }
  return [...groups.values()];
}

function formatOf(item) {
  return (item.format || "").trim().toUpperCase();
}

function greeting(hour) {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  if (hour >= 17 && hour < 22) return "Good evening";
  return "Late-night listening";
}

// What a search result already is in your library, if anything.
function libraryBadge(entry) {
  if (!entry) return null;
  const prog = entry.progress || {};
  if (prog.finished) return "✓ Finished";
  if (entry.downloaded) return "✓ Downloaded";
  if (prog.position > 5 || prog.trackIndex > 0) return `In progress · ${Math.round(audiobookEstimate(entry).percentage)}%`;
  if (entry.saved) return "★ Want to Listen";
  return null;
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: PAD },
  header: { marginBottom: 14 },
  brand: { color: theme.text, fontSize: 24, fontWeight: "800" },
  today: { color: theme.dim, fontSize: 13, marginTop: 3 },
  todayMore: { color: theme.accent, fontWeight: "700" },
  backRow: { flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 10 },
  back: { color: theme.accent, fontSize: 16 },

  // Search + paste card
  omni: { backgroundColor: theme.card, borderRadius: 14, borderWidth: 1, borderColor: theme.border, marginBottom: 10 },
  omniFocus: { borderColor: theme.accent + "99" },
  omniRow: { flexDirection: "row", alignItems: "center", height: 50, paddingRight: 7 },
  omniIcon: { width: 44, alignItems: "center", justifyContent: "center" },
  omniInput: { flex: 1, color: theme.text, fontSize: 15, height: 50, paddingVertical: 0 },
  omniDivider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.border, marginLeft: 44 },
  goBtn: { height: 34, paddingHorizontal: 14, borderRadius: 10, backgroundColor: theme.button, justifyContent: "center", marginLeft: 6 },
  goTxt: { color: "#fff", fontWeight: "700", fontSize: 13 },
  clearBtn: { width: 28, height: 28, borderRadius: 14, backgroundColor: "#ffffff14", alignItems: "center", justifyContent: "center", marginHorizontal: 4 },
  addBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: theme.button, alignItems: "center", justifyContent: "center", marginLeft: 6 },
  addBtnOff: { backgroundColor: "#ffffff0d" },
  linkHint: { color: theme.dim, fontSize: 12, lineHeight: 17, marginTop: -2, marginBottom: 10, paddingHorizontal: 4 },

  // On-phone downloads banner
  dlBanner: {
    flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: theme.card, borderWidth: 1,
    borderColor: theme.border, borderRadius: 12, paddingVertical: 10, paddingLeft: 12, paddingRight: 8, marginBottom: 10,
  },
  dlTop: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  dlTxt: { color: theme.text, fontSize: 13, fontWeight: "600", flex: 1 },
  dlPct: { color: theme.sub, fontSize: 12, fontWeight: "700", fontVariant: ["tabular-nums"] },
  iconBadge: { width: 36, height: 36, borderRadius: 18, backgroundColor: theme.accent + "22", alignItems: "center", justifyContent: "center" },
  track: { height: 3, backgroundColor: theme.border, borderRadius: 2, marginTop: 7, overflow: "hidden" },
  fill: { height: 3, backgroundColor: theme.accent, borderRadius: 2 },

  // Sections
  sectionRow: { flexDirection: "row", alignItems: "center", marginTop: 26, marginBottom: 10, minHeight: 20 },
  section: { color: theme.sub, fontWeight: "700", fontSize: 13, letterSpacing: 0.6, textTransform: "uppercase", flexShrink: 1 },
  count: {
    color: theme.sub, fontSize: 11, fontWeight: "700", backgroundColor: "#ffffff12", borderRadius: 8,
    paddingHorizontal: 7, paddingVertical: 1, marginLeft: 8, overflow: "hidden", fontVariant: ["tabular-nums"],
  },
  sectionAction: { color: theme.accent, fontSize: 13, fontWeight: "600" },
  bleed: { marginHorizontal: -PAD },
  homeContent: { paddingHorizontal: PAD, paddingBottom: 96 },
  shelf: { gap: 12, paddingHorizontal: PAD },
  shelfCard: { width: SHELF },
  cardTitle: { color: theme.text, fontSize: 12.5, fontWeight: "600", lineHeight: 16, marginTop: 7 },
  cardMeta: { color: theme.dim, fontSize: 11.5, marginTop: 2 },

  // TorBox queue (inset grouped list)
  group: { backgroundColor: theme.card, borderRadius: 14, borderWidth: 1, borderColor: theme.border, overflow: "hidden" },
  groupSep: { height: StyleSheet.hairlineWidth, backgroundColor: theme.border, marginLeft: 70 },
  qRow: { flexDirection: "row", alignItems: "flex-start", paddingRight: 2 },
  qMain: { flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 12, paddingLeft: 12 },
  qTitle: { color: theme.text, fontWeight: "600", fontSize: 14 },
  qMeta: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 5 },
  statusChip: { fontSize: 11, fontWeight: "700", borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2, overflow: "hidden", fontVariant: ["tabular-nums"] },
  qWhen: { color: theme.dim, fontSize: 11.5, flexShrink: 1 },
  qDetail: { color: theme.dim, fontSize: 12, lineHeight: 16, marginTop: 5 },
  qStop: { width: 40, height: 46, marginTop: 12, alignItems: "center", justifyContent: "center" }, // centred on the cover
  emptyQueue: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
  emptyTitle: { color: theme.text, fontWeight: "600", fontSize: 14 },
  emptyTxt: { color: theme.dim, fontSize: 12.5, lineHeight: 17, marginTop: 2 },

  // Chips
  chipRow: { gap: 8, paddingHorizontal: PAD },
  chip: { backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border, borderRadius: 18, paddingHorizontal: 15, height: 36, justifyContent: "center", maxWidth: 220 },
  chipTxt: { color: theme.text, fontWeight: "600", fontSize: 13.5 },

  // Latest additions
  feedGrid: { flexDirection: "row", flexWrap: "wrap", columnGap: GRID_GAP, rowGap: 18 },
  instantBadge: {
    position: "absolute", top: 6, right: 6, width: 22, height: 22, borderRadius: 11, overflow: "hidden",
    backgroundColor: "#000000a6", color: "#fde047", fontSize: 11, textAlign: "center", lineHeight: 22,
  },

  // Notices, buttons, empty states
  notice: { padding: 16, gap: 6 },
  noticeHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  warnDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.warn },
  noticeTitle: { color: theme.text, fontWeight: "700", fontSize: 15, flexShrink: 1 },
  noticeTxt: { color: theme.sub, fontSize: 13, lineHeight: 18 },
  noticeErr: { color: theme.dim, fontSize: 11.5, lineHeight: 16 }, // raw cause, for the curious — not the headline
  accentBtn: { alignSelf: "flex-start", minHeight: 40, justifyContent: "center", backgroundColor: theme.accent + "26", borderRadius: 10, paddingHorizontal: 18, marginTop: 6 },
  accentTxt: { color: theme.accent, fontWeight: "700" },
  secondaryBtn: { alignSelf: "flex-start", minHeight: 40, justifyContent: "center", backgroundColor: "#ffffff0d", borderWidth: 1, borderColor: theme.border, borderRadius: 10, paddingHorizontal: 16, marginTop: 4 },
  secondaryBtnWide: { minHeight: 44, alignItems: "center", justifyContent: "center", backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border, borderRadius: 12, marginTop: 20 },
  secondaryTxt: { color: theme.text, fontWeight: "600" },
  emptyBox: { alignItems: "center", marginTop: 32, gap: 10, paddingHorizontal: 20 },
  hello: { color: theme.dim, textAlign: "center", lineHeight: 20 },

  // Search results
  resultCount: { color: theme.dim, fontSize: 12.5, marginTop: 2, marginBottom: 8 },
  row: { flexDirection: "row", gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border },
  title: { color: theme.text, fontWeight: "600" },
  author: { color: theme.sub, fontSize: 13, marginTop: 1 },
  meta: { color: theme.dim, fontSize: 12, marginTop: 3 },
  badge: { color: theme.accent, fontSize: 12, fontWeight: "700", marginTop: 3 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  instantTag: {
    color: "#fff", fontSize: 11, fontWeight: "700", backgroundColor: theme.accent2, borderRadius: 6,
    paddingHorizontal: 6, paddingVertical: 1, marginTop: 3, overflow: "hidden",
  },
  otherRow: { paddingLeft: 24, paddingVertical: 8 },
  moreUploads: { paddingVertical: 8, paddingLeft: 68 },
  moreUploadsTxt: { color: theme.accent, fontWeight: "600", fontSize: 13 },
  filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 6 },
  srcRow: { flexDirection: "row", gap: 8, paddingHorizontal: PAD, marginTop: 14 },
  srcChip: { backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
  srcChipOn: { backgroundColor: theme.button, borderColor: theme.button },
  srcChipTxt: { color: theme.sub, fontWeight: "600", fontSize: 13 },
  srcChipTxtOn: { color: "#fff" },
  filterChip: { backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
  filterChipActive: { backgroundColor: theme.button, borderColor: theme.button },
  filterChipTxt: { color: theme.sub, fontWeight: "600", fontSize: 13 },
  filterChipTxtActive: { color: "#fff" },
  more: { alignItems: "center", paddingVertical: 16 },
  moreTxt: { color: theme.accent, fontWeight: "700" },
});
