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

export async function getSettings() {
  const [apiKey, abbDomain, instant] = await Promise.all([
    getTorboxKey(),
    AsyncStorage.getItem(DOMAIN_KEY),
    AsyncStorage.getItem(INSTANT_KEY),
  ]);
  return {
    apiKey,
    abbDomain: abbDomain || "audiobookbay.lu",
    instantOnly: instant === "1",
  };
}

export async function isConfigured() {
  const s = await getSettings();
  return !!s.apiKey;
}
