// src/sync.js — optional cloud sync via the Audibola sync service (Netlify).
//
// The app stays the brain: the service just stores ONE library JSON document
// per sync secret, and every merge is the same monotone merge paste-restore
// uses (newest play position per book wins, bookmarks union, stats max-merge).
// Two devices syncing through a dumb document store therefore converge, in
// either order, with no conflict prompts.
//
// The TorBox key NEVER travels (buildBackup never contained it). The sync
// secret is a shared passphrase chosen by the user, stored in SecureStore;
// the service keys documents by its sha256 prefix, not the phrase.
//
// "Downloaded" is a per-device fact (files live on the phone), so sync carries
// the LIST of downloaded ids: a book downloaded on the other device becomes
// "elsewhere" here — and with auto-download on, quietly fetches from TorBox
// (which already has the file cached: same account, same magnet).
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";

import { buildBackup, restoreBackup } from "./backup";
import { getLibrary } from "./library";
import { startDownload } from "./downloads";
import { getStreams } from "./api";
import { getTorboxKey } from "./solo/settings";
import { listAccountHashes } from "./solo/torbox";
import { decodeItemId } from "./solo/itemid";

export const SYNC_URL = "https://audibola-sync.netlify.app/.netlify/functions/sync";

const SECRET_STORE = "bustaudio_sync_secret";
const STATE_KEY = "bustaudio_sync_state"; // { lastSyncAt }
const OPTS_KEY = "bustaudio_sync_opts"; // { atLaunch, autoDownload }
const ELSEWHERE_KEY = "bustaudio_elsewhere"; // [bookId]

export async function getSyncSecret() {
  const v = await SecureStore.getItemAsync(SECRET_STORE);
  return v && v.length ? v : "";
}

export async function setSyncSecret(secret) {
  const v = String(secret || "").trim();
  if (v) await SecureStore.setItemAsync(SECRET_STORE, v);
  else await SecureStore.deleteItemAsync(SECRET_STORE);
}

export async function getSyncOpts() {
  try {
    return { atLaunch: false, autoDownload: false, ...(JSON.parse((await AsyncStorage.getItem(OPTS_KEY)) || "{}")) };
  } catch (_) {
    return { atLaunch: false, autoDownload: false };
  }
}

export async function setSyncOpts(patch) {
  const opts = await getSyncOpts();
  const next = { ...opts, ...patch };
  await AsyncStorage.setItem(OPTS_KEY, JSON.stringify(next));
  return next;
}

export async function getSyncState() {
  try {
    return JSON.parse((await AsyncStorage.getItem(STATE_KEY)) || "null");
  } catch (_) {
    return null;
  }
}

export async function getElsewhere() {
  try {
    const list = JSON.parse((await AsyncStorage.getItem(ELSEWHERE_KEY)) || "[]");
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

// One full round: pull the shared doc, merge it in, push the merged result
// back. The service never merges, so this order makes last-played positions
// win regardless of which device syncs first.
export async function syncNow() {
  const secret = await getSyncSecret();
  if (secret.length < 8)
    throw new Error("Set a sync secret first — Settings → Sync (8+ characters, the same phrase on every device).");

  let res;
  try {
    res = await fetch(SYNC_URL, { headers: { "x-sync-secret": secret } });
  } catch (_) {
    throw new Error("Couldn't reach the sync service — check the connection.");
  }
  if (!res.ok) throw new Error(`The sync service said: HTTP ${res.status}.`);

  let added = 0;
  let updated = 0;
  let remoteDownloads = [];
  const remote = await res.json().catch(() => null);
  if (remote && remote.doc) {
    const merged = await restoreBackup(JSON.stringify(remote.doc), { applySettings: false });
    added = merged.added;
    updated = merged.updated;
    if (Array.isArray(remote.doc.downloads)) remoteDownloads = remote.doc.downloads;
  }

  const mine = await buildBackup();
  let put;
  try {
    put = await fetch(SYNC_URL, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-sync-secret": secret },
      body: mine,
    });
  } catch (_) {
    throw new Error("Couldn't upload to the sync service — this device is unchanged.");
  }
  if (!put.ok) throw new Error(`The sync service rejected the upload (HTTP ${put.status}).`);

  const at = Date.now();
  await AsyncStorage.setItem(STATE_KEY, JSON.stringify({ lastSyncAt: at }));

  // "Downloaded elsewhere" is read from the TorBox ACCOUNT, not just the other
  // device's snapshot: every shared account keeps one download ledger, so any
  // library book whose info-hash already sits in that ledger is a quiet fetch
  // away — whoever added it, however stale the backup docs are. The remote
  // downloads array remains as a hint for ids the ledger can't see (e.g. the
  // other device downloaded a file we haven't even got metadata for yet).
  const accountHashes = await loadAccountHashes();
  const lib = await getLibrary();
  const elsewhere = [];
  for (const id of Object.keys(lib)) {
    const entry = lib[id];
    if (!entry || entry.downloaded) continue;
    if (remoteDownloads.includes(id)) { elsewhere.push(id); continue; }
    const d = decodeItemId(id);
    if (d && d.infohash && accountHashes.has(String(d.infohash).toLowerCase())) elsewhere.push(id);
  }
  if (elsewhere.length) {
    const known = new Set([...(await getElsewhere()), ...elsewhere]);
    await AsyncStorage.setItem(ELSEWHERE_KEY, JSON.stringify([...known]));
  }
  const opts = await getSyncOpts();
  if (opts.autoDownload && elsewhere.length) fetchElsewhere(elsewhere).catch(() => { });

  return { added, updated, at, elsewhere: elsewhere.length };
}

// Best-effort: without the TorBox key (or with TorBox down) sync still works —
// the account ledger just contributes nothing this round.
async function loadAccountHashes() {
  try {
    const key = await getTorboxKey();
    if (!key) return new Set();
    return await listAccountHashes(key);
  } catch (_) {
    return new Set();
  }
}

// Quietly pull books the other device has downloaded. Sequential — polite to
// TorBox — and a failure just leaves the book as "elsewhere" for a later tap.
export async function fetchElsewhere(ids) {
  for (const id of ids) {
    try {
      const entry = (await getLibrary())[id];
      if (!entry || entry.downloaded) continue;
      const st = await getStreams(id);
      if (st && Array.isArray(st.files) && st.files.length) startDownload(entry, st.files);
    } catch (_) {
      /* stays "elsewhere"; user can tap later */
    }
  }
}

// Fire-and-forget on launch: never block or alarm the app over sync.
export async function autoSyncOnLaunch() {
  const [secret, opts] = await Promise.all([getSyncSecret(), getSyncOpts()]);
  if (secret.length < 8 || !opts.atLaunch) return null;
  try {
    return await syncNow();
  } catch (_) {
    return null;
  }
}
