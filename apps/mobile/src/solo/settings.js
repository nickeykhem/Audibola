// src/solo/settings.js — on-device configuration for solo mode.
// TorBox key in SecureStore; domain + toggles in AsyncStorage.
import * as SecureStore from "expo-secure-store";
import AsyncStorage from "@react-native-async-storage/async-storage";

const KEY_STORE = "bustaudio_solo_torbox_key";
const DOMAIN_KEY = "bustaudio_solo_abb_domain";
const INSTANT_KEY = "bustaudio_solo_instant_only";

export async function saveTorboxKey(key) {
  if (key) await SecureStore.setItemAsync(KEY_STORE, key.trim());
  else await SecureStore.deleteItemAsync(KEY_STORE);
}
export async function getTorboxKey() {
  return (await SecureStore.getItemAsync(KEY_STORE)) || "";
}
export async function saveAbbDomain(domain) {
  await AsyncStorage.setItem(DOMAIN_KEY, String(domain || "").trim() || "audiobookbay.lu");
}
export async function saveInstantOnly(on) {
  await AsyncStorage.setItem(INSTANT_KEY, on ? "1" : "");
}

// Goodreads shelf (optional second Discover feed). Stored as typed — a bare
// user number or a pasted profile link; goodreads.js parses it per use.
const GR_USER_KEY = "bustaudio_solo_gr_user";
const GR_SHELF_KEY = "bustaudio_solo_gr_shelf";
export const DEFAULT_GR_USER = "41427358"; // nickey-khemchandani; "" in Settings disables the shelf feed
export async function saveGrUserId(value) {
  // An explicitly blanked field disables the shelf feed; stored as "off"
  // because empty-string persistence varies across AsyncStorage backends.
  // getSettings maps "off" back to "" so Settings shows the field as blank.
  await AsyncStorage.setItem(GR_USER_KEY, String(value || "").trim() || "off");
}
export async function saveGrShelf(value) {
  const v = String(value || "").trim();
  if (v) await AsyncStorage.setItem(GR_SHELF_KEY, v);
  else await AsyncStorage.removeItem(GR_SHELF_KEY);
}

export async function getSettings() {
  const [apiKey, abbDomain, instant, grUser, grShelf] = await Promise.all([
    getTorboxKey(),
    AsyncStorage.getItem(DOMAIN_KEY),
    AsyncStorage.getItem(INSTANT_KEY),
    AsyncStorage.getItem(GR_USER_KEY),
    AsyncStorage.getItem(GR_SHELF_KEY),
  ]);
  return {
    apiKey,
    abbDomain: abbDomain || "audiobookbay.lu",
    instantOnly: instant === "1",
    // Ships pointed at the owner's shelf: Discover IS the Goodreads want-to-
    // read list out of the box; Settings can retarget or blank it (then the
    // feed falls back to AudiobookBay's latest listings).
    // null = never configured → ship the owner's shelf. "off" (or blank)
    // disables the shelf feed → Discover falls back to ABB listings.
    grUser: (() => {
      const v = String(grUser == null ? DEFAULT_GR_USER : grUser).trim();
      return v.toLowerCase() === "" || v.toLowerCase() === "off" ? "" : v;
    })(),
    grShelf: grShelf || "to-read",
  };
}

export async function isConfigured() {
  const s = await getSettings();
  return !!s.apiKey;
}
