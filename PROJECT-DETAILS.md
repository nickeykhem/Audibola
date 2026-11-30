# BusTAudio Solo — project details

Personal, self-contained Android audiobook app. **No Stremio, no server** — everything
runs on the phone. Registered here 2026-11-30; this folder is the catalog copy
(full git history, no build artifacts). The working clone (node_modules, APK output)
lives at `~/audiobook-lab/BusTAudioBooks-App`.

## What it does
- Searches **AudiobookBay** (torrents → TorBox) and **Archive.org** (direct files, no
  key needed) on-device; results show real book covers (iTunes → GoogleBooks →
  OpenLibrary cascade).
- Bottom tabs: **Library / Discover / Settings**. Discover = ABB newest + Archive
  favourites feed.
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
| `archiveorg.js` | Archive.org search API + item expansion to direct file chapters |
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
- `app.json` 4.1.0 / `versionCode` **10** / runtimeVersion 4.1.0. Package
  `com.bustaudio.app`.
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
- `harness/live-solo.mjs` / `live-search.mjs` / `live2.mjs`: esbuild-bundled with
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
- TorBox stream URLs embed the API key as `?token=` — never screenshot/share app logs.

## State @ 2026-11-30
- v4.1.0 / versionCode 10 APK built (arm64) and **installed on the phone**
  (adb serial `8a31d1dc`) — upgrade install over previous solo build, same keystore.
- 392/392 tests passing; bundle export clean; git clean at `f539548`.
- Next candidates (not started): release feed / in-app update check for solo,
  search-result source badges, Windows (desktop/) build of the solo engine.
