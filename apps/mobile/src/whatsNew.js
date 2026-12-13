// src/whatsNew.js — the "What's new" sheet shown once after an update (and
// any time from Settings → About). Bump `id` when the list changes.
import AsyncStorage from "@react-native-async-storage/async-storage";

const KEY = "bustaudio_whats_new_seen";

export const WHATS_NEW = {
  id: "4.9.0",
  items: [
    { icon: "📖", title: "Read along", body: "Player → Read: flip the book into its ebook, synced to the audio. Turn a page and the audio jumps with you. No ebook yet? Search Gutenberg, Internet Archive or Pirate Bay and grab one." },
    { icon: "🔊", title: "Downloaded = really downloaded", body: "Downloads live on the phone — they play even when TorBox is down." },
    { icon: "📚", title: "Your Goodreads shelf", body: "Your shelves show as lists in the Library (Goodreads user id in Settings)." },
    { icon: "🏴‍☠️", title: "Pirate Bay source", body: "Any search can also ask The Pirate Bay — results stream through TorBox." },
    { icon: "🔄", title: "Backup & sync", body: "A backup code in Settings keeps your library safe across devices." },
    { icon: "🚘", title: "Android Auto", body: "Your downloaded books are on the car's screen and resume where you left off." },
    { icon: "📊", title: "Your listening", body: "Stats, streaks, time per book and an optional daily goal, under the Home greeting." },
    { icon: "🔔", title: "Notifications", body: "Hear when a waiting book lands on TorBox — even with the app closed." },
  ],
};

export async function whatsNewPending() {
  try {
    return (await AsyncStorage.getItem(KEY)) !== WHATS_NEW.id;
  } catch (_) {
    return false;
  }
}

export async function markWhatsNewSeen() {
  try {
    await AsyncStorage.setItem(KEY, WHATS_NEW.id);
  } catch (_) {
    /* shown again next launch */
  }
}
