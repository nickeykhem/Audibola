import React, { useState } from "react";
import { View, Text, TextInput, StyleSheet, ActivityIndicator, ScrollView, Switch, KeyboardAvoidingView, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { theme } from "../src/theme";
import { health } from "../src/api";
import { saveTorboxKey, saveAbbDomain, saveInstantOnly } from "../src/solo/settings";
import { GradientButton } from "../src/ui";

export default function SetupScreen({ nav }) {
  const [key, setKey] = useState("");
  const [domain, setDomain] = useState("audiobookbay.lu");
  const [instant, setInstant] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const insets = useSafeAreaInsets();

  async function connect() {
    setError(null);
    const apiKey = key.trim();
    if (!apiKey) {
      setError("Your TorBox API key is required — find it on torbox.app under Settings → API.");
      return;
    }
    setBusy(true);
    try {
      // Save first (health() reads saved settings), then validate with a live call.
      await saveTorboxKey(apiKey);
      await saveAbbDomain(domain.trim() || "audiobookbay.lu");
      await saveInstantOnly(instant);
      const h = await health();
      if (h && h.torboxKeyValid === false) {
        await saveTorboxKey("");
        setError("TorBox rejected that key. Copy it again from torbox.app → Settings → API.");
      } else {
        nav.reset("search");
        return;
      }
    } catch (e) {
      setError(e.message || "Couldn't reach TorBox. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={styles.wrap} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]} keyboardShouldPersistTaps="handled">
      <Text style={styles.h1}>BusTAudio</Text>
      <Text style={styles.sub}>Everything runs on this phone — no server to run.</Text>
      <View style={styles.steps}>
        <Text style={styles.step}>1. Sign in at torbox.app, open Settings → API, and copy your API key.</Text>
        <Text style={styles.step}>2. Paste it below. It is stored in the phone's secure keystore and only ever sent to TorBox.</Text>
        <Text style={styles.step}>3. Find a book, then stream or download it for offline listening.</Text>
      </View>

      <Text style={styles.label}>TorBox API key</Text>
      <TextInput
        style={styles.input}
        placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
        placeholderTextColor={theme.dim}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        value={key}
        onChangeText={setKey}
        editable={!busy}
        accessibilityLabel="TorBox API key"
      />
      <Text style={styles.label}>AudiobookBay domain</Text>
      <TextInput
        style={styles.input}
        placeholder="audiobookbay.lu"
        placeholderTextColor={theme.dim}
        autoCapitalize="none"
        autoCorrect={false}
        value={domain}
        onChangeText={setDomain}
        editable={!busy}
        accessibilityLabel="AudiobookBay domain"
      />
      <Text style={styles.hint}>
        Only change this if AudiobookBay has moved to a new domain.
      </Text>

      <View style={styles.row}>
        <View style={{ flex: 1 }}>
          <Text style={styles.label}>Instant streaming only</Text>
          <Text style={styles.hint}>Hide books TorBox hasn't cached yet, so every result plays immediately.</Text>
        </View>
        <Switch value={instant} onValueChange={setInstant} trackColor={{ true: theme.accent }} />
      </View>

      {error ? <Text style={styles.err} accessibilityLiveRegion="polite">{error}</Text> : null}

      <GradientButton onPress={connect} disabled={busy} style={{ marginTop: 22 }}>
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnTxt}>Connect</Text>}
      </GradientButton>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: theme.bg },
  content: { flexGrow: 1, paddingHorizontal: 24, justifyContent: "center" },
  steps: { gap: 12, marginBottom: 24, padding: 16, backgroundColor: theme.card, borderRadius: 12 },
  step: { color: theme.text, lineHeight: 22 },
  h1: { color: theme.text, fontSize: 30, fontWeight: "800", marginBottom: 4 },
  sub: { color: theme.sub, marginBottom: 24 },
  label: { color: theme.text, fontWeight: "700", marginBottom: 6, marginTop: 16 },
  input: {
    backgroundColor: theme.card, color: theme.text, borderWidth: 1, borderColor: theme.border,
    borderRadius: 10, padding: 12, minHeight: 48,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 20 },
  hint: { color: theme.dim, fontSize: 12, marginTop: 8 },
  err: { color: "#f87171", marginTop: 14 },
  btnTxt: { color: "#fff", fontWeight: "700", fontSize: 16 },
});
