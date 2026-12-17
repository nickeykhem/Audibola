import React, { useEffect, useState, useCallback, useRef } from "react";
import { View, Text, TextInput, TouchableOpacity, StyleSheet, ActivityIndicator, Alert, Linking, ScrollView, Switch, Share } from "react-native";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import * as FileSystem from "expo-file-system/legacy";
import * as IntentLauncher from "expo-intent-launcher";
import { theme, ACCENTS, appliedAccent, storedAccent, saveAccent } from "../src/theme";
import { getPrefix, clearPrefix } from "../src/config";
import { getSettings as getSoloSettings, saveTorboxKey, saveAbbDomain, saveInstantOnly, saveGrUserId, saveGrShelf } from "../src/solo/settings";
import { accountBridge } from "../src/account";
import { appVersion, health } from "../src/api";
import { latestRelease } from "../src/github";
import { cmpVersion } from "../src/version";
import { formatBytes, formatSpeed } from "../src/format";
import {
  useSettings, setSetting, SPEED_OPTIONS, JUMP_BACK_OPTIONS, JUMP_FORWARD_OPTIONS, BEDTIME_START_OPTIONS, BEDTIME_MINUTE_OPTIONS,
  DAILY_GOAL_OPTIONS,
} from "../src/settings";
import { applyJumpIntervals, setRate } from "../src/player";
import { downloadsSizeBytes, deleteAllDownloads, downloadSizes } from "../src/downloads";
import { freeDownload } from "../src/freeDownload";
import { clearDownloadFlags } from "../src/library";
import { useScreenPad } from "../src/layout";
import { buildBackup, restoreBackup } from "../src/backup";
import {
  getSyncSecret,
  setSyncSecret,
  getSyncOpts,
  setSyncOpts,
  getSyncState,
  syncNow,
} from "../src/sync";
import { Sheet, CoverArt } from "../src/ui";
import { WhatsNewSheet } from "../src/components/WhatsNewSheet";
import { notificationsAllowed } from "../src/notify";
import { whisperAvailable } from "../src/wordsync";

export default function SettingsScreen({ nav }) {
  const version = (Constants.expoConfig && Constants.expoConfig.version) || "?";
  const settings = useSettings();
  const topPad = useScreenPad();
  const [server, setServer] = useState("");
  const [solo, setSolo] = useState({ apiKey: "", abbDomain: "audiobookbay.lu", instantOnly: false, grUser: "", grShelf: "to-read" });
  useEffect(() => {
    getSoloSettings().then(setSolo).catch(() => {});
  }, []);
  async function updateSolo(patch) {
    const next = { ...solo, ...patch };
    setSolo(next);
    if ("apiKey" in patch) await saveTorboxKey(next.apiKey.trim());
    if ("abbDomain" in patch) await saveAbbDomain(next.abbDomain.trim());
    if ("instantOnly" in patch) await saveInstantOnly(next.instantOnly);
    if ("grUser" in patch) await saveGrUserId(next.grUser);
    if ("grShelf" in patch) await saveGrShelf(next.grShelf);
  }
  const [checking, setChecking] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState(null);
  const [syncUi, setSyncUi] = useState({
    has: false, draft: "", busy: false, status: null,
    atLaunch: false, autoDownload: false, lastSyncAt: null,
  });
  const scroll = useRef(null);
  const sectionOffsets = useRef({});
  const [status, setStatus] = useState(null);
  const [usage, setUsage] = useState(null); // bytes, or null while loading
  const [restoring, setRestoring] = useState(false);
  const [restoreText, setRestoreText] = useState("");
  const [accentChoice, setAccentChoice] = useState(storedAccent);
  const [whatsNew, setWhatsNew] = useState(false);
  const [sizes, setSizes] = useState(null); // "loading" | [{ entry, bytes }] while the manager is open

  useEffect(() => {
    (async () => {
      const p = await getPrefix();
      if (p) {
        // Show host only, hide the config blob (which contains the key).
        try {
          const u = new URL(p);
          setServer(u.host);
        } catch (_) {
          setServer("Saved connection");
        }
      }
    })();
  }, []);

  const refreshUsage = useCallback(async () => {
    setUsage(await downloadsSizeBytes());
  }, []);
  useEffect(() => { refreshUsage(); }, [refreshUsage]);

  useEffect(() => {
    (async () => {
      const [secret, opts, state] = await Promise.all([getSyncSecret(), getSyncOpts(), getSyncState()]);
      setSyncUi((s) => ({ ...s, has: !!secret, atLaunch: !!opts.atLaunch, autoDownload: !!opts.autoDownload, lastSyncAt: state && state.lastSyncAt }));
    })().catch(() => {});
  }, []);

  async function setSpeed(v) {
    await setSetting("speed", v);
    // Apply immediately if something is playing.
    setRate(v).catch(() => {});
  }

  async function setJump(key, v) {
    await setSetting(key, v);
    applyJumpIntervals().catch(() => {});
  }

  // Downloads by size, so the biggest can go first.
  function manageDownloads() {
    setSizes("loading");
    downloadSizes().then(setSizes).catch(() => setSizes([]));
  }

  function confirmFree(entry) {
    Alert.alert("Delete download?", `Free the space used by "${entry.title}"? Your progress and bookmarks are kept.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete", style: "destructive",
        onPress: async () => {
          await freeDownload(entry.id);
          setSizes((list) => (Array.isArray(list) ? list.filter((item) => item.entry.id !== entry.id) : list));
          refreshUsage();
        },
      },
    ]);
  }

  function wipeDownloads() {
    Alert.alert(
      "Delete all downloads?",
      `This frees ${formatBytes(usage || 0) || "0 B"} of storage. Listening progress is kept.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete all", style: "destructive",
          onPress: async () => {
            await deleteAllDownloads();
            await clearDownloadFlags();
            refreshUsage();
          },
        },
      ]
    );
  }

  async function saveSyncSecret() {
    const v = syncUi.draft.trim();
    if (v && v.length < 8) { setSyncUi((s) => ({ ...s, status: "Use at least 8 characters." })); return; }
    await setSyncSecret(v);
    setSyncUi((s) => ({ ...s, has: !!v, draft: "", status: v ? "Secret saved. Type this same phrase on your other device." : "Sync turned off." }));
  }

  async function runSyncNow() {
    setSyncUi((s) => ({ ...s, busy: true, status: null }));
    try {
      const r = await syncNow();
      setSyncUi((s) => ({ ...s, busy: false, status: `Synced — ${r.added} new, ${r.updated} updated${r.elsewhere ? ` · ${r.elsewhere} on TorBox to fetch` : ""}.`, lastSyncAt: r.at }));
    } catch (e) {
      setSyncUi((s) => ({ ...s, busy: false, status: e.message || "Sync failed." }));
    }
  }

  async function testConnection() {
    setTestingConnection(true);
    setConnectionStatus(null);
    try {
      const r = await health();
      const bits = [];
      bits.push(r && r.torboxKeyValid === true ? "TorBox key valid" : r && r.torboxKeyValid === false ? "TorBox key missing or invalid — add it above (needed for AudiobookBay books only)" : "TorBox not reported");
      bits.push(r && r.abbStatus === "unreachable" ? "AudiobookBay: blocked or down on this network — searches will fail here (mobile data often works)" : "AudiobookBay: not probed yet (a search will tell)");
      setConnectionStatus(bits.join(". ") + ".");
    } catch (_) {
      setConnectionStatus("Could not test right now. Check your connection; downloaded books still work offline.");
    } finally {
      setTestingConnection(false);
    }
  }

  async function checkUpdates() {
    setChecking(true);
    setStatus(null);
    try {
      // 1) OTA (JS) update. The template's EAS project never publishes updates
      // for our runtimeVersion, so checkForUpdateAsync THROWS here — App.js
      // wraps the same call; we must too, or the GitHub check below never runs.
      if (Updates.isEnabled) {
        try {
          const res = await Updates.checkForUpdateAsync();
          if (res.isAvailable) {
            await Updates.fetchUpdateAsync();
            Alert.alert("Update ready", "A new version is ready. Reload now?", [
              { text: "Later", style: "cancel" },
              { text: "Reload", onPress: () => Updates.reloadAsync().catch(() => {}) },
            ]);
            return;
          }
        } catch (_) {
          /* no update server for this build — GitHub below is the real channel */
        }
      }
      // 2) Native (APK) update — from the paired server if there is one,
      // otherwise from this repo's GitHub Releases (solo builds: no server,
      // but releases are the delivery channel).
      let info = null;
      try { info = await appVersion(); } catch (_) { /* solo: no server */ }
      if (!info || !info.apkUrl || !info.latestVersion) {
        info = await latestRelease().catch(() => null);
      }
      if (info && info.apkUrl && info.latestVersion && cmpVersion(version, info.latestVersion) < 0) {
        Alert.alert(
          "New version available",
          `Version ${info.latestVersion} is ready. Download and install it now?`,
          [
            { text: "Later", style: "cancel" },
            { text: "Download", onPress: () => installApk(info) },
          ]
        );
        return;
      }
      setStatus(`You're on the latest version (${version}).`);
    } catch (_) {
      setStatus("Couldn't check right now. Try again later.");
    } finally {
      setChecking(false);
    }
  }

  async function installApk(info) {
    try {
      setStatus("Downloading update…");
      // Save into the SHARED Downloads folder so the APK survives and can be
      // tapped in the Files app. The real directory is "Download" (singular) —
      // creating a NEW top-level folder ("Downloads") is blocked under scoped
      // storage, which is why earlier builds quietly fell back to the cache.
      // No mkdir: write straight into the existing folder, try each candidate.
      const name = `audibola-${info.latestVersion}.apk`;
      const candidates = ["file:///storage/emulated/0/Download/", "file:///storage/emulated/0/Downloads/"];
      let to = null;
      let dl = null;
      for (const dir of candidates) {
        try {
          await FileSystem.deleteAsync(dir + name, { idempotent: true });
          const r = await FileSystem.downloadAsync(info.apkUrl, dir + name);
          if (r && r.status === 200) { to = dir + name; dl = r; break; }
        } catch (e) {
          // this location refused the write — try the next
        }
      }
      if (!to) {
        to = FileSystem.cacheDirectory + name;
        await FileSystem.deleteAsync(to, { idempotent: true });
        dl = await FileSystem.downloadAsync(info.apkUrl, to);
      }
      if (!dl || dl.status !== 200) {
        setStatus("Download failed — try again.");
        return;
      }
      if (typeof dl.totalBytes === "number" && dl.totalBytes < 1024 * 1024) {
        // A real APK is ~40 MB; a few bytes means we saved an error page, which
        // is exactly what makes the installer silently do nothing.
        setStatus("Download looks broken (file too small) — try again.");
        return;
      }
      const inDownloads = candidates.some((dir) => String(to).startsWith(dir));
      const contentUri = await FileSystem.getContentUriAsync(dl.uri);
      // Android gates installs per LAUNCHING app ("Install unknown apps" for
      // Audibola itself — separate from the browser's allowance). If it isn't
      // granted the installer opens and silently fails, so offer the exact
      // settings toggle right from here.
      const openInstallPermission = () =>
        IntentLauncher.startActivityAsync("android.settings.MANAGE_UNKNOWN_APP_SOURCES", {
          data: "package:com.bustaudio.app",
        }).catch(() => setStatus("Android wouldn't open that setting."));
      const where = inDownloads ? `Saved as ${name} in your Downloads folder.` : `Saved in the app cache as ${name}.`;
      Alert.alert("Downloaded", `Install Audibola ${info.latestVersion}? The app will restart. ${where} If nothing opens, tap the file in Files — if Android blocks it, allow installs for Audibola once and retry.`, [
        { text: "Cancel", style: "cancel" },
        { text: "Allow installs", onPress: openInstallPermission },
        {
          text: "Install",
          onPress: () =>
            IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
              data: contentUri,
              type: "application/vnd.android.package-archive",
              flags: 0x18000000, // GRANT_READ_URI_PERMISSION | NEW_TASK (some OEMs silently drop installs without NEW_TASK)
            }).catch(() => setStatus("Installer wouldn't open — tap the file in Downloads.")),
        },
      ]);
    } catch (e) {
      setStatus(`Update failed: ${e.message || "try again."}`);
    }
  }

  async function shareBackup() {
    try {
      await Share.share({ title: "Audibola backup", message: await buildBackup() });
    } catch (e) {
      Alert.alert("Couldn't make a backup", e.message || "Try again.");
    }
  }

  async function runRestore() {
    try {
      const { added, updated } = await restoreBackup(restoreText);
      setRestoring(false);
      Alert.alert("Backup restored", `${added} book${added === 1 ? "" : "s"} added, ${updated} updated. Books play again once your server resolves them.`);
    } catch (e) {
      Alert.alert("Couldn't restore", e.message || "Something went wrong.");
    }
  }

  function pickAccent(key) {
    saveAccent(key);
    setAccentChoice(key);
  }

  function changeServer() {
    Alert.alert("Disconnect?", "This clears your TorBox key from the app.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Disconnect", style: "destructive",
        onPress: async () => {
          await accountBridge.signOut().catch(() => {});
          await saveTorboxKey("");
          await clearPrefix().catch(() => {});
          setSolo((s) => ({ ...s, apiKey: "", keyDraft: "" }));
          nav.reset("setup");
        },
      },
    ]);
  }

  return (
    <View style={[styles.wrap, { paddingTop: topPad }]}>
      <Text style={styles.brand}>Settings</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.sectionNav} contentContainerStyle={{ gap: 8, paddingBottom: 10 }}>
        {["Playback", "Appearance", "Listening", "Notifications", "Downloads", "Backup", "Sync", "Connection", "About"].map((section) => (
          <TouchableOpacity key={section} style={styles.sectionLink} accessibilityRole="button" accessibilityLabel={`Settings section: ${section}`} onPress={() => scroll.current?.scrollTo({ y: Math.max(0, (sectionOffsets.current[section] || 0) - 8), animated: true })}>
            <Text style={styles.sectionLinkText}>{section}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
      <ScrollView ref={scroll} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 90 }}>

        <TouchableOpacity style={[styles.card, { minHeight: 64 }]} accessibilityRole="button" onPress={() => nav.navigate("account")}><Text style={styles.label}>Personal library</Text><Text style={styles.labelSub}>Private sign-in and sync with your Windows app</Text></TouchableOpacity>

        <Text style={styles.sectionHead} accessibilityRole="header" onLayout={(event) => { sectionOffsets.current["Playback"] = event.nativeEvent.layout.y; }}>Playback</Text>
        <View style={styles.card}>
          <Text style={styles.label}>Chapter display</Text>
          <Text style={styles.labelSub}>Show chapters and parts below the player, or open them in a separate menu.</Text>
          <View style={styles.chipRow}>
            {[["below", "Below player"], ["menu", "Separate menu"]].map(([value, label]) => {
              const active = value === (settings.chapterDisplay === "menu" ? "menu" : "below");
              return <TouchableOpacity key={value} style={[styles.chip, { minHeight: 48, justifyContent: "center" }, active && styles.chipActive]} accessibilityRole="radio" accessibilityState={{ checked: active }} onPress={() => setSetting("chapterDisplay", value)}>
                <Text style={[styles.chipTxt, active && styles.chipTxtActive]}>{label}</Text>
              </TouchableOpacity>;
            })}
          </View>
          <Divider />
          <Text style={styles.label}>Default speed</Text>
          <Text style={styles.labelSub}>For books you haven’t started — each book remembers its own speed.</Text>
          <ChipRow
            options={SPEED_OPTIONS.some((v) => Math.abs(v - settings.speed) < 0.001)
              ? SPEED_OPTIONS
              : [...SPEED_OPTIONS, settings.speed].sort((a, b) => a - b)}
            value={settings.speed}
            format={formatSpeed}
            onSelect={setSpeed}
          />
          <Divider />
          <Text style={styles.label}>Skip back</Text>
          <ChipRow
            options={JUMP_BACK_OPTIONS}
            value={settings.jumpBack}
            format={(v) => `${v}s`}
            onSelect={(v) => setJump("jumpBack", v)}
          />
          <Divider />
          <Text style={styles.label}>Skip forward</Text>
          <ChipRow
            options={JUMP_FORWARD_OPTIONS}
            value={settings.jumpForward}
            format={(v) => `${v}s`}
            onSelect={(v) => setJump("jumpForward", v)}
          />
          <Divider />
          <SwitchRow
            label="Load last book on launch"
            sub="Opens the app ready to resume where you left off"
            value={!!settings.autoResume}
            onChange={(v) => setSetting("autoResume", v)}
          />
          <Divider />
          <SwitchRow
            label="Smart rewind"
            sub="Step back when you resume after a pause — a few seconds after a short one, 15 after ten minutes, 30 after an hour (and a full minute after a sleep timer)"
            value={settings.smartRewind !== false}
            onChange={(v) => setSetting("smartRewind", v)}
          />
          <Divider />
          <SwitchRow
            label="Fade out sleep timer"
            sub="Lower the volume over a timer's last 30 seconds instead of stopping abruptly"
            value={settings.sleepFade !== false}
            onChange={(v) => setSetting("sleepFade", v)}
          />
          <Divider />
          {whisperAvailable() ? (
            <>
              <SwitchRow
                label="Word highlighting"
                sub="While reading along, transcribe the audio on-device (whisper, one-time ~57 MB download) and light up the exact word being spoken"
                value={settings.wordSync !== false}
                onChange={(v) => setSetting("wordSync", v)}
              />
              <Divider />
            </>
          ) : null}
          <SwitchRow
            label="Shake for +5 minutes"
            sub="While a sleep timer is fading, shake the phone to snooze it five more minutes"
            value={settings.shakeSnooze !== false}
            onChange={(v) => setSetting("shakeSnooze", v)}
          />
          <Divider />
          <SwitchRow
            label="Smart chapter sleep"
            sub="The sleep timer offers the first chapter end 20-40 minutes away — stop at a boundary, not mid-sentence"
            value={settings.smartSleep !== false}
            onChange={(v) => setSetting("smartSleep", v)}
          />
          <Divider />
          <SwitchRow
            label="“Fell asleep?” rewind"
            sub="The morning after a long night session, offer to jump back to where that session began"
            value={settings.fellAsleep !== false}
            onChange={(v) => setSetting("fellAsleep", v)}
          />
          <Divider />
          <SwitchRow
            label="Finish-time estimates"
            sub="Show when a book will end — clock time if you keep going, or a day at your average pace"
            value={settings.paceEstimates !== false}
            onChange={(v) => setSetting("paceEstimates", v)}
          />
          <Divider />
          <SwitchRow
            label="Auto-start next volume"
            sub="When a series book ends, start the next volume you own instead of waiting"
            value={!!settings.autoNextBook}
            onChange={(v) => setSetting("autoNextBook", v)}
          />
          <Divider />
          <SwitchRow
            label="Bedtime sleep timer"
            sub={`Start a ${settings.bedtimeMinutes || 30}-minute sleep timer whenever you start listening between ${hourLabel(settings.bedtimeStart ?? 22)} and 6 am`}
            value={!!settings.bedtimeTimer}
            onChange={(v) => setSetting("bedtimeTimer", v)}
          />
          {settings.bedtimeTimer ? (
            <>
              <Text style={styles.label}>Starting at</Text>
              <ChipRow
                options={BEDTIME_START_OPTIONS}
                value={settings.bedtimeStart ?? 22}
                format={hourLabel}
                onSelect={(v) => setSetting("bedtimeStart", v)}
              />
              <Text style={styles.label}>Timer length</Text>
              <ChipRow
                options={BEDTIME_MINUTE_OPTIONS}
                value={settings.bedtimeMinutes || 30}
                format={(v) => `${v} min`}
                onSelect={(v) => setSetting("bedtimeMinutes", v)}
              />
            </>
          ) : null}
        </View>

        <Text style={styles.sectionHead} accessibilityRole="header" onLayout={(event) => { sectionOffsets.current["Appearance"] = event.nativeEvent.layout.y; }}>Appearance</Text>
        <View style={styles.card}>
          <Text style={styles.label}>Accent colour</Text>
          <View style={styles.swatches}>
            {Object.entries(ACCENTS).map(([key, a]) => {
              const active = accentChoice === key;
              return (
                <TouchableOpacity
                  key={key}
                  style={styles.swatchWrap}
                  onPress={() => pickAccent(key)}
                  accessibilityRole="button"
                  accessibilityLabel={`${a.name} accent`}
                  accessibilityState={{ selected: active }}
                >
                  <View style={[styles.swatch, { backgroundColor: a.accent }, active && styles.swatchActive]} />
                  <Text style={[styles.swatchTxt, active && { color: theme.text }]}>{a.name}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          {accentChoice !== appliedAccent ? (
            <>
              <Divider />
              <TouchableOpacity style={styles.inlineBtn} onPress={() => Updates.reloadAsync().catch(() => {})}>
                <Text style={[styles.inlineBtnTxt, { color: ACCENTS[accentChoice].accent }]}>Restart the app to apply {ACCENTS[accentChoice].name}</Text>
              </TouchableOpacity>
            </>
          ) : null}
        </View>

        <Text style={styles.sectionHead} accessibilityRole="header" onLayout={(event) => { sectionOffsets.current["Listening"] = event.nativeEvent.layout.y; }}>Listening</Text>
        <View style={styles.card}>
          <Text style={styles.label}>Daily goal</Text>
          <Text style={styles.labelSub}>Minutes a day to aim for — tracked in your listening stats and Library.</Text>
          <ChipRow
            options={DAILY_GOAL_OPTIONS}
            value={settings.dailyGoal || 0}
            format={(v) => (v ? `${v} min` : "Off")}
            onSelect={(v) => setSetting("dailyGoal", v)}
          />
          <Divider />
          <TouchableOpacity style={styles.inlineBtn} onPress={() => nav.navigate("stats")}>
            <Text style={[styles.inlineBtnTxt, { color: theme.accent }]}>Listening stats ›</Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.sectionHead} accessibilityRole="header" onLayout={(event) => { sectionOffsets.current["Notifications"] = event.nativeEvent.layout.y; }}>Notifications</Text>
        <View style={styles.card}>
          <SwitchRow
            label="Ready on TorBox"
            sub="When a book you chose to download when ready has been fetched (the app checks about every half hour)"
            value={settings.notifyReady !== false}
            onChange={(v) => { setSetting("notifyReady", v); if (v) notificationsAllowed(true).catch(() => {}); }}
          />
          <Divider />
          <SwitchRow
            label="New books in your series"
            sub="When the next book of a series you're listening to comes out (checked once a day)"
            value={settings.notifyReleases !== false}
            onChange={(v) => { setSetting("notifyReleases", v); if (v) notificationsAllowed(true).catch(() => {}); }}
          />
        </View>

        <Text style={styles.sectionHead} accessibilityRole="header" onLayout={(event) => { sectionOffsets.current["Downloads"] = event.nativeEvent.layout.y; }}>Downloads</Text>
        <View style={styles.card}>
          <SwitchRow
            label="Wi-Fi only"
            sub="Never download over mobile data"
            value={!!settings.wifiOnly}
            onChange={(v) => setSetting("wifiOnly", v)}
          />
          <Divider />
          <SwitchRow
            label="Auto-delete finished"
            sub="Free the files of finished books on next launch (progress is kept)"
            value={!!settings.autoDeleteFinished}
            onChange={(v) => setSetting("autoDeleteFinished", v)}
          />
          <Divider />
          <Row label="Storage used" value={usage == null ? "…" : formatBytes(usage) || "0 B"} />
          {usage > 0 && (
            <>
              <Divider />
              <TouchableOpacity style={styles.inlineBtn} onPress={manageDownloads}>
                <Text style={[styles.inlineBtnTxt, { color: theme.accent }]}>Manage downloads ›</Text>
              </TouchableOpacity>
              <Divider />
              <TouchableOpacity style={styles.inlineBtn} onPress={wipeDownloads}>
                <Text style={styles.inlineBtnTxt}>Delete all downloads</Text>
              </TouchableOpacity>
            </>
          )}
        </View>

        <Text style={styles.sectionHead} accessibilityRole="header" onLayout={(event) => { sectionOffsets.current["Backup"] = event.nativeEvent.layout.y; }}>Backup</Text>
        <View style={styles.card}>
          <Text style={styles.cardNote}>
            Your progress, bookmarks and stats live only on this phone. Save a backup to Drive, email or notes,
            and paste it back in after a reinstall or on a new phone.
          </Text>
          <Divider />
          <TouchableOpacity style={styles.inlineBtn} onPress={shareBackup}>
            <Text style={[styles.inlineBtnTxt, { color: theme.accent }]}>Back up library…</Text>
          </TouchableOpacity>
          <Divider />
          <TouchableOpacity style={styles.inlineBtn} onPress={() => { setRestoreText(""); setRestoring(true); }}>
            <Text style={[styles.inlineBtnTxt, { color: theme.accent }]}>Restore from a backup…</Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.sectionHead} accessibilityRole="header" onLayout={(event) => { sectionOffsets.current["Sync"] = event.nativeEvent.layout.y; }}>Sync</Text>
        <View style={styles.card}>
          <Text style={styles.cardNote}>
            Keep your devices in step through a tiny private sync service: books, read status and play
            positions merge newest-first. Your TorBox key never leaves this device.
          </Text>
          <Divider />
          <Text style={styles.cardLabel}>Sync secret (any phrase, same on every device)</Text>
          <TextInput
            style={styles.soloInput}
            placeholder={syncUi.has ? "••••••••  (typed here replaces it)" : "e.g. purple-garden-snail-42"}
            placeholderTextColor={theme.dim}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            value={syncUi.draft}
            onChangeText={(t) => setSyncUi((s) => ({ ...s, draft: t }))}
            accessibilityLabel="Sync secret"
          />
          {syncUi.draft ? (
            <TouchableOpacity style={styles.inlineBtn} onPress={saveSyncSecret}>
              <Text style={[styles.inlineBtnTxt, { color: theme.accent }]}>Save secret</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity style={styles.inlineBtn} onPress={runSyncNow} disabled={syncUi.busy || !syncUi.has}>
            <Text style={[styles.inlineBtnTxt, { color: !syncUi.busy && syncUi.has ? theme.accent : theme.dim }]}>
              {syncUi.busy ? "Syncing…" : "Sync now"}
            </Text>
          </TouchableOpacity>
          {syncUi.lastSyncAt && !syncUi.busy ? (
            <Text style={styles.rowSub}>Last sync: {new Date(syncUi.lastSyncAt).toLocaleString()}</Text>
          ) : null}
          {syncUi.status ? (
            <Text style={styles.cardNote} accessibilityLiveRegion="polite">{syncUi.status}</Text>
          ) : null}
          <Divider />
          <SwitchRow
            label="Sync when the app opens"
            value={syncUi.atLaunch}
            onChange={async (v) => { const o = await setSyncOpts({ atLaunch: v }); setSyncUi((s) => ({ ...s, atLaunch: o.atLaunch })); }}
          />
          <SwitchRow
            label="Auto-download books"
            sub="Books downloaded on your other device pull from TorBox after a sync."
            value={syncUi.autoDownload}
            onChange={async (v) => { const o = await setSyncOpts({ autoDownload: v }); setSyncUi((s) => ({ ...s, autoDownload: o.autoDownload })); }}
          />
        </View>

        <Text style={styles.sectionHead} accessibilityRole="header" onLayout={(event) => { sectionOffsets.current["Connection"] = event.nativeEvent.layout.y; }}>Connection</Text>
        <View style={styles.card}>
          <Text style={styles.cardNote}>Runs entirely on this phone — no server.</Text>
          <Row label="TorBox key" value={solo.apiKey ? `${solo.apiKey.slice(0, 4)}…${solo.apiKey.slice(-4)}` : "not set"} />
          <TextInput
            style={styles.soloInput}
            placeholder="Replace TorBox API key…"
            placeholderTextColor={theme.dim}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            value={solo.keyDraft || ""}
            onChangeText={(t) => setSolo((s) => ({ ...s, keyDraft: t }))}
            accessibilityLabel="TorBox API key"
          />
          {solo.keyDraft ? (
            <TouchableOpacity style={styles.inlineBtn} onPress={() => { updateSolo({ apiKey: solo.keyDraft, keyDraft: "" }); }}>
              <Text style={[styles.inlineBtnTxt, { color: theme.accent }]}>Save key</Text>
            </TouchableOpacity>
          ) : null}
          <Divider />
          <Text style={styles.cardLabel}>AudiobookBay domain</Text>
          <TextInput
            style={styles.soloInput}
            placeholder="audiobookbay.lu"
            placeholderTextColor={theme.dim}
            autoCapitalize="none"
            autoCorrect={false}
            value={solo.abbDomain}
            onChangeText={(t) => setSolo((s) => ({ ...s, abbDomain: t }))}
            onEndEditing={() => updateSolo({ abbDomain: solo.abbDomain })}
            accessibilityLabel="AudiobookBay domain"
          />
          <Divider />
          <Text style={styles.cardLabel}>Goodreads user number</Text>
          <TextInput
            style={styles.soloInput}
            placeholder="e.g. 12345678 — or paste your goodreads.com profile link"
            placeholderTextColor={theme.dim}
            autoCapitalize="none"
            autoCorrect={false}
            value={solo.grUser}
            onChangeText={(t) => setSolo((s) => ({ ...s, grUser: t }))}
            onEndEditing={() => updateSolo({ grUser: solo.grUser })}
            accessibilityLabel="Goodreads user number"
          />
          <Text style={styles.cardNote}>Shows your Goodreads shelf instead of ABB's latest listings — no key, no login. Type “off” to switch back to ABB. Your number is in your profile link: goodreads.com/user/show/&lt;number&gt;-name.</Text>
          <Text style={styles.cardLabel}>Goodreads shelf</Text>
          <TextInput
            style={styles.soloInput}
            placeholder="to-read"
            placeholderTextColor={theme.dim}
            autoCapitalize="none"
            autoCorrect={false}
            value={solo.grShelf}
            onChangeText={(t) => setSolo((s) => ({ ...s, grShelf: t }))}
            onEndEditing={() => updateSolo({ grShelf: solo.grShelf })}
            accessibilityLabel="Goodreads shelf"
          />
          <Text style={styles.cardNote}>Any shelf works — to-read, currently-reading, read, or a custom one (“book club”).</Text>
          <View style={styles.soloRow}>
            <Text style={{ color: theme.text, flex: 1 }}>Instant streaming only</Text>
            <Switch value={!!solo.instantOnly} onValueChange={(v) => updateSolo({ instantOnly: v })} trackColor={{ true: theme.accent }} />
          </View>
          <Divider />
          <TouchableOpacity style={styles.inlineBtn} onPress={testConnection} disabled={testingConnection} accessibilityRole="button" accessibilityState={{ busy: testingConnection, disabled: testingConnection }}>
            {testingConnection ? <ActivityIndicator color={theme.accent} /> : <Text style={[styles.inlineBtnTxt, { color: theme.accent }]}>Test connection</Text>}
          </TouchableOpacity>
          {connectionStatus ? <Text style={styles.cardNote} accessibilityLiveRegion="polite">{connectionStatus}</Text> : null}
          <Divider />
          <TouchableOpacity style={styles.inlineBtn} onPress={changeServer}>
            <Text style={styles.inlineBtnTxt}>Disconnect (clear key)</Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.sectionHead} accessibilityRole="header" onLayout={(event) => { sectionOffsets.current["About"] = event.nativeEvent.layout.y; }}>About</Text>
        <View style={styles.card}>
          <Row label="App version" value={version} />
          <Divider />
          <Row label="Update" value={Updates.updateId ? String(Updates.updateId).slice(0, 8) : "embedded"} />
          <Divider />
          <TouchableOpacity style={styles.inlineBtn} onPress={() => setWhatsNew(true)}>
            <Text style={[styles.inlineBtnTxt, { color: theme.accent }]}>{"What's new"}</Text>
          </TouchableOpacity>
          <Divider />
          <TouchableOpacity style={styles.inlineBtn} onPress={checkUpdates} disabled={checking}>
            {checking
              ? <ActivityIndicator color={theme.accent} size="small" />
              : <Text style={[styles.inlineBtnTxt, { color: theme.accent }]}>Check for updates</Text>}
          </TouchableOpacity>
        </View>
        {status ? <Text style={styles.status}>{status}</Text> : null}

        <Text style={styles.foot}>
          Everything streams and downloads through your own TorBox account. Your key stays in your
          install link on this device.
        </Text>
      </ScrollView>

      <WhatsNewSheet visible={whatsNew} onClose={() => setWhatsNew(false)} />

      <Sheet visible={sizes != null} onClose={() => setSizes(null)} title="Downloads by size" maxHeight={480}>
        {sizes === "loading" ? <ActivityIndicator color={theme.accent} style={{ marginVertical: 20 }} /> : null}
        {Array.isArray(sizes) && sizes.length === 0 ? <Text style={styles.sheetNote}>No downloaded books.</Text> : null}
        {(Array.isArray(sizes) ? sizes : []).map(({ entry, bytes }) => (
          <View key={entry.id} style={styles.dlRow}>
            <CoverArt uri={entry.poster} size={40} radius={6} />
            <View style={{ flex: 1 }}>
              <Text style={styles.rowValue} numberOfLines={1}>{entry.title}</Text>
              <Text style={styles.rowSub}>
                {formatBytes(bytes) || "0 B"}{entry.progress && entry.progress.finished ? " · finished" : ""}
              </Text>
            </View>
            <TouchableOpacity onPress={() => confirmFree(entry)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} accessibilityLabel={`Delete download of ${entry.title}`}>
              <Text style={styles.deleteTxt}>Delete</Text>
            </TouchableOpacity>
          </View>
        ))}
      </Sheet>

      <Sheet visible={restoring} onClose={() => setRestoring(false)} title="Restore from a backup">
        <Text style={styles.sheetNote}>
          Paste the whole backup text. Books you already have keep whichever progress is newer; bookmarks are combined.
        </Text>
        <TextInput
          style={styles.restoreInput}
          value={restoreText}
          onChangeText={setRestoreText}
          placeholder='{"format":"bustaudio-backup", …}'
          placeholderTextColor={theme.dim}
          multiline
          autoCorrect={false}
          autoCapitalize="none"
        />
        <TouchableOpacity style={[styles.restoreBtn, !restoreText.trim() && { opacity: 0.4 }]} disabled={!restoreText.trim()} onPress={runRestore}>
          <Text style={styles.restoreBtnTxt}>Restore</Text>
        </TouchableOpacity>
      </Sheet>
    </View>
  );
}

function hourLabel(hour) {
  if (hour === 0) return "midnight";
  if (hour === 12) return "noon";
  return hour < 12 ? `${hour} am` : `${hour - 12} pm`;
}

function Row({ label, value }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue} numberOfLines={1}>{value}</Text>
    </View>
  );
}

function SwitchRow({ label, sub, value, onChange }) {
  return (
    <View style={styles.row}>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowValue}>{label}</Text>
        {sub ? <Text style={styles.rowSub}>{sub}</Text> : null}
      </View>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        trackColor={{ false: theme.border, true: theme.accent2 }}
        thumbColor={value ? theme.accent : theme.sub}
      />
    </View>
  );
}

function ChipRow({ options, value, format, onSelect }) {
  return (
    <View style={styles.chipRow}>
      {options.map((v) => {
        const active = Math.abs(v - value) < 0.001;
        return (
          <TouchableOpacity
            key={String(v)}
            style={[styles.chip, active && styles.chipActive]}
            onPress={() => onSelect(v)}
          >
            <Text style={[styles.chipTxt, active && styles.chipTxtActive]}>{format(v)}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

function Divider() {
  return <View style={styles.divider} />;
}

const styles = StyleSheet.create({
  sectionNav: { flexGrow: 0 },
  sectionLink: { minHeight: 48, paddingHorizontal: 14, borderRadius: 24, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.card, justifyContent: "center" },
  sectionLinkText: { color: theme.sub, fontWeight: "600" },
  wrap: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: 16 },
  brand: { color: theme.text, fontSize: 22, fontWeight: "800", marginBottom: 6 },
  sectionHead: { color: theme.sub, fontWeight: "700", fontSize: 13, textTransform: "uppercase", marginTop: 18, marginBottom: 8 },
  card: { backgroundColor: theme.card, borderRadius: 12, borderWidth: 1, borderColor: theme.border, paddingHorizontal: 14 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 13, gap: 12 },
  rowLabel: { color: theme.sub },
  rowValue: { color: theme.text, fontWeight: "600", flexShrink: 1 },
  rowSub: { color: theme.dim, fontSize: 12, marginTop: 2 },
  divider: { height: 1, backgroundColor: theme.border },
  swatches: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 14 },
  swatchWrap: { alignItems: "center", gap: 6, minWidth: 52 },
  swatch: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, borderColor: "transparent" },
  swatchActive: { borderColor: "#fff", transform: [{ scale: 1.1 }] },
  swatchTxt: { color: theme.dim, fontSize: 11, fontWeight: "600" },
  label: { color: theme.sub, marginTop: 12 },
  labelSub: { color: theme.dim, fontSize: 12, marginTop: 2 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingVertical: 12 },
  chip: { backgroundColor: theme.bg, borderWidth: 1, borderColor: theme.border, borderRadius: 16, paddingHorizontal: 13, paddingVertical: 7 },
  chipActive: { backgroundColor: theme.button, borderColor: theme.accent },
  chipTxt: { color: theme.sub, fontWeight: "600", fontSize: 13 },
  chipTxtActive: { color: "#fff" },
  inlineBtn: { minHeight: 48, paddingVertical: 13, alignItems: "flex-start" },
  soloInput: {
    backgroundColor: theme.bg, color: theme.text, borderWidth: 1, borderColor: theme.border,
    borderRadius: 10, padding: 12, minHeight: 48, marginTop: 8,
  },
  soloRow: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 14 },
  cardLabel: { color: theme.text, fontWeight: "700", marginTop: 14 },
  inlineBtnTxt: { color: theme.warn, fontWeight: "600" },
  cardNote: { color: theme.dim, fontSize: 12, lineHeight: 17, paddingVertical: 12 },
  sheetNote: { color: theme.dim, fontSize: 12, marginBottom: 10, paddingHorizontal: 4 },
  restoreInput: {
    color: theme.text, backgroundColor: theme.bg, borderWidth: 1, borderColor: theme.border, borderRadius: 10,
    padding: 12, height: 140, textAlignVertical: "top", fontSize: 12, marginHorizontal: 4,
  },
  restoreBtn: { backgroundColor: theme.button, borderRadius: 10, paddingVertical: 12, alignItems: "center", marginTop: 12, marginHorizontal: 4 },
  restoreBtnTxt: { color: "#fff", fontWeight: "700" },
  status: { color: theme.dim, textAlign: "center", marginTop: 12 },
  dlRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 4, borderBottomWidth: 1, borderBottomColor: theme.border },
  deleteTxt: { color: theme.danger, fontWeight: "700" },
  foot: { color: theme.dim, fontSize: 12, textAlign: "center", marginTop: 24, lineHeight: 18 },
});
