# Audibola Solo — project details

Personal, self-contained Android audiobook app. **No Stremio, no server** — everything
runs on the phone. Registered here 2026-11-30; this folder is the catalog copy
(full git history, no build artifacts). The working clone (node_modules, APK output)
lives at `~/audiobook-lab/BusTAudioBooks-App`.

## What it does
- **AudiobookBay is the sole browse/search source** (torrents → TorBox); results show
  real book covers (iTunes → GoogleBooks → OpenLibrary cascade). Per user decision
  2026-11-30 the Archive.org feed was REMOVED ("free book rubbish") — no fallback
  mixing, even when ABB is unreachable the app says so instead. The archiveorg module
  stays only so `arv:` ids saved by 4.1.0/4.1.1 still stream from the library.
- Bottom tabs: **Library / Download / Settings** (v4.2.0). The middle tab is
  download-first: always-open "Add a book via TorBox" card (page URL / magnet / hash),
  "On TorBox" queue (tap = status, long-press = remove), then WANT TO LISTEN, a demoted
  "Search AudiobookBay" row, Browse chips and the ABB homepage feed ("LATEST ADDITIONS")
  as secondary — ABB blocks scraping ~3 days, links still work through TorBox.
  ("LATEST ADDITIONS"); homepage curation order is preserved and instant-only does
  NOT filter browsing (it is a stream-time policy only).
- **Paste-a-link import** (v4.1.3): pill under the search bar → paste an ABB book
  page URL (browse in Chrome yourself — one page fetch dodges the scraper ban),
  a magnet, or a raw 40-char infohash. Parses title/cover/infohash/trackers, builds
  the magnet (falls back to standard trackers), hands it to TorBox; BookScreen then
  shows "queued / not cached / ready" states exactly like search results.
- Opens a book into chapter-by-chapter playback with resume (continue where left off).
- Streams via TorBox CDN links (HTTP 206 range support → chapter markers) or directly
  from archive.org. Downloads for offline use supported.
- Cloudflare challenges on ABB: embedded **WebView solve-and-retry**
  (`ChallengeSolver.js`) — user solves once, engine continues the request.
- ABB search is deadline-capped (12 s) so a blocked ISP can't hold Archive.org hostage.

## Provenance
- Fork of https://github.com/AFK-Goblin/BusTAudioBooks-App (upstream `origin`; no push
  access — effectively local-only). Upstream app is Stremio/server-backed (v3.3.2);
  solo conversion rewired `src/api.js` to `src/solo/engine.js` keeping identical
  export shapes so all UI funnels through unchanged.
- Solo commits: `f539548` (2026-11-30, this conversion + Archive.org + Discover,
  v4.1.0) on top of `ec5ed97` (upstream download/stream fixes).

## Module map (`src/solo/`)
| File | Role |
|---|---|
| `abb.js` | AudiobookBay HTML scrapers (search, latest, detail) |
| `archiveorg.js` | Archive.org item → direct files; kept ONLY for playback of legacy `arv:` library saves (not searched) |
| `linkimport.js` | "Paste a link" import: ABB book page URL, magnet, or bare 40-char infohash → single playable result |
| `torbox.js` | TorBox client: magnet add, cached check, stream links |
| `covers.js` | Cover-art cascade iTunes → GoogleBooks → OpenLibrary |
| `engine.js` | Orchestrator behind the app's api contract (search/latest/meta/stream/health) |
| `transport.js` | fetch wrapper + Cloudflare/network-block escape hatch |
| `ChallengeSolver.js` | WebView challenge solve-and-continue |
| `settings.js` | TorBox key (SecureStore) + ABB domain + instant-only flag |
| `b64.js` | no-Buffer base64url — must stay byte-identical to Node Buffer so server-minted `tbab:` ids still decode |
| `itemid.js` | id encode/decode (`tbab:` torrents, archive items) |
| `cache.js` | TTL cache + `withTimeout` race helper |

## Identity & upgrade rules (critical)
- `app.json` 4.1.2 / `versionCode` **12** / runtimeVersion 4.1.2. Package
  `com.bustaudio.app`.
- **Version bump pitfall:** android/ is prebuilt, so `android/app/build.gradle`
  hard-codes `versionCode`/`versionName` — bump BOTH app.json and build.gradle or the
  APK keeps the old version (build succeeds silently).
- **Keystore:** `bustaudio-solo.keystore` in repo root (alias `bustsolo`, pass
  `bustsolo2026`), master copy `~/audiobook-lab/bustaudio-solo.keystore`. Wired in
  `android/app/build.gradle` `signingConfigs.solo` — path resolves relative to
  `android/app/`, so the in-repo copy must stay present or `validateSigningRelease`
  fails. Reuse for ALL builds or in-place upgrade on the phone breaks.

## Build recipe (verified)
1. `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home`,
   `ANDROID_HOME=/opt/homebrew/share/android-commandlinetools` (platform-tools,
   platforms;android-36, build-tools;36.0.0, NDK 27.1.12297006).
2. This Mac uses an authenticated system proxy; Java tools can't take creds → run
   `~/audiobook-lab/proxy_bridge.py 18889` and point sdkmanager/Gradle at it
   (gradle.properties `systemProp.*.proxyHost/Port`).
3. Gates first: `npx jest` (51 suites / 392 tests) and
   `npx expo export --platform android` (catches import errors faster than Gradle).
4. `npx expo prebuild --platform android`, then
   `cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a`
   (~11 s incremental; first-ever ~1 h). APK → `android/app/build/outputs/apk/release/`.
5. Verify: `apksigner verify`, `aapt2 dump badging` (versionCode), Hermes magic
   `C61FBC03` on the bundle. Install: `adb -s <serial> install -r app-release.apk`
   (platform-tools adb, not on PATH by default).
- `android/build.gradle` has a subprojects afterEvaluate rewriting NDK 27.0.12077973 →
  27.1.12297006 (lib pin vs react-native pin) — **keep**, avoids a second ~800 MB NDK.
- NDK mirror if needed: `mirrors.cloud.tencent.com/AndroidSDK/android-ndk-r27b-darwin.zip`.
- npm registry throws intermittent 403s — retry `npm install`.

## Live-test harness (no device needed)
- From `apps/mobile/`: `harness/live-solo.mjs` / `live-search.mjs` / `live2.mjs`: esbuild-bundled with
  stubs (`harness/stubs/`) for expo-secure-store + async-storage → runs the REAL
  engine against live ABB/Archive.org/TorBox from node.
  `npx esbuild harness/live-search.mjs --bundle --platform=node --format=esm
  --outfile=/tmp/x.mjs --alias:expo-secure-store=./harness/stubs/secure-store.js
  --alias:@react-native-async-storage/async-storage=./harness/stubs/async-storage.js`

## Hard UI contracts (don't break on source changes)
1. `poster` must exist when search results first render — `CoverArt` (src/ui.js) never
   re-fetches; missing poster = gradient placeholder forever.
2. `remoteSource` (src/chapters/sources.ts) needs HTTP 206 + Content-Range for chapter
   markers on streamed books (TorBox CDN does; archive.org direct files do).
   No partial reads = chapters silently lost until downloaded.

## Known-stable quirks
- Personal library cloud sync (`src/account.js` → `/app/accounts/*`) is inert without a
  server — intentional.
- `getSeries` / `getSimilar` / `appVersion` return null by design; releaseAlerts and
  "next in series" off (server-only Audible lookups not ported).
- ABB intermittently redirects `?s=` searches to homepage → transient; retry, or change
  `abbDomain` in Settings. ABB detail pages often lack File Size → 0/'?' normal.
- ABB host = 176.97.124.219 (UA hosting): `audiobookbay.lu`/`.is`/`.nl` all resolve to
  it, so domain rotation does NOT diversify routes; only `audiobookbay.to`
  (162.4.84.240) is on different infra.
- Network reality (verified 2026-11-30): home Wi-Fi + Mac LAN = TCP black-hole (needs
  proxy to reach ABB); phone on CMHK mobile = works but INTERMITTENT (fetched ABB at
  23:35, cert-interstitial/hang by 23:50). Phone Tailscale is not the culprit (no
  default route through it; MagicDNS resolves ABB correctly).
- Engine timeouts are tiered: a full 15 s race timeout trips a 60 s SOFT breaker;
  hard chain failures (all domains refused) trip the 10 min breaker.
- TorBox stream URLs embed the API key as `?token=` — never screenshot/share app logs.

## State @ 2026-11-30
- v4.1.3 / versionCode 13 APK built (arm64) and **installed on the phone**
  (adb serial `8a31d1dc`) — upgrade install over previous solo build, same keystore.
- 401/401 tests passing (adds linkimport: magnet, live ABB page parse, error paths,
  shaped-result navigation); bundle export clean.
- Live phone verification (mobile data): paste-hash → BookScreen → TorBox accepted
  (instant-only correctly reported "not cached, re-checking"). Page-URL paste works
  whenever the phone can reach ABB; ABB's scraper ban (site answers then blocks for
  ~3 days) is exactly why the paste flow exists — browse in Chrome, import one link.
- Next candidates (not started): release feed / in-app update check for solo,
  search-result source badges, Windows (desktop/) build of the solo engine.

## Launcher icon (v4.2.0)
Generated at build-time by `/Users/nickey/.hermes/cache/audibola_icon2.py` (PIL, 1080-design
space supersampled 4x): fuchsia→violet→amber orb, dark equalizer bars, cream play badge,
headphone band with side cups on #15101c. Emitted as PNG bytes inside the existing .webp
filenames across all mipmap densities (legacy + round + adaptive foreground 0.60 scale so
everything survives the 66dp safe circle) and drawable-*/splashscreen_logo.png. Adaptive
XML (mipmap-anydpi-v26) unchanged — background stays @color/iconBackground. Vision-QA'd
(tile + circle/square mask mocks) before shipping. To restyle: edit the script, rerun,
gradle assembleRelease.
