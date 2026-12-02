// src/solo/ChallengeSolver.js — the Cloudflare escape hatch.
// When AudiobookBay serves a challenge, transport.js calls the registered
// handler; this component shows a real browser sheet so the user can tap the
// "verify" checkbox (or wait for the auto pass). Once the solved page loads,
// its HTML is posted back and the search continues. The WebView stays mounted
// for a few minutes afterwards so follow-up pages ride the solved session.
import React, { useEffect, useRef, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from "react-native";
import WebView from "react-native-webview";
import { theme } from "../theme";
import { setChallengeHandler } from "./transport";

let resolveCurrent = null;
let webviewAliveUntil = 0;
let lastTargetUrl = null;

export default function ChallengeSolver() {
  const [url, setUrl] = useState(null);
  const webviewRef = useRef(null);

  useEffect(() => {
    setChallengeHandler((target) =>
      new Promise((resolve) => {
        resolveCurrent = resolve;
        lastTargetUrl = target;
        setUrl(target);
        // If nothing solves within 3 minutes, give up and error out.
        setTimeout(() => {
          if (resolveCurrent) {
            const done = resolveCurrent;
            resolveCurrent = null;
            setUrl(null);
            done(null);
          }
        }, 180000);
      })
    );
    return () => setChallengeHandler(null);
  }, []);

  function finish(html) {
    const done = resolveCurrent;
    resolveCurrent = null;
    webviewAliveUntil = Date.now() + 5 * 60 * 1000;
    if (done) done(html || null);
    setUrl(null);
  }

  if (!url) return null;

  return (
    <View style={styles.sheet}>
      <View style={styles.bar}>
        <ActivityIndicator color={theme.accent} size="small" />
        <Text style={styles.barTxt} numberOfLines={1}>
          AudiobookBay wants a quick check — solve it below, then wait a moment.
        </Text>
        <TouchableOpacity onPress={() => finish(null)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Text style={styles.cancel}>Cancel</Text>
        </TouchableOpacity>
      </View>
      <WebView
        ref={webviewRef}
        source={{ uri: url }}
        style={{ flex: 1, backgroundColor: "#fff" }}
        javaScriptEnabled
        domStorageEnabled
        cacheEnabled
        sharedCookiesEnabled
        startInLoadingState
        onMessage={(evt) => {
          try {
            const msg = JSON.parse(evt.nativeEvent.data);
            if (msg.type === "page") finish(msg.html);
          } catch (_) {
            /* ignore */
          }
        }}
        onLoadEnd={() => {
          // Ask the loaded document: if it's no longer a challenge page, hand back the HTML.
          webviewRef.current?.injectJavaScript(`
            (function () {
              try {
                var t = document.title || "";
                var b = document.body ? document.body.innerText.slice(0, 400) : "";
                var challenged = /just a moment|attention required|verifying you are human/i.test(t + " " + b);
                if (!challenged && document.readyState === "complete") {
                  window.ReactNativeWebView.postMessage(JSON.stringify({ type: "page", html: document.documentElement.outerHTML }));
                } else if (!challenged) {
                  setTimeout(function () {
                    window.ReactNativeWebView.postMessage(JSON.stringify({ type: "page", html: document.documentElement.outerHTML }));
                  }, 600);
                }
              } catch (e) {
                window.ReactNativeWebView.postMessage(JSON.stringify({ type: "page", html: "" }));
              }
              return true;
            })();
          `);
        }}
      />
    </View>
  );
}

export function solverKeepAlive() {
  return webviewAliveUntil > Date.now();
}
export function solverLastUrl() {
  return lastTargetUrl;
}

const styles = StyleSheet.create({
  sheet: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: theme.bg, zIndex: 999 },
  bar: {
    flexDirection: "row", alignItems: "center", gap: 10, padding: 12,
    backgroundColor: theme.card, borderBottomWidth: 1, borderBottomColor: theme.border,
  },
  barTxt: { color: theme.text, flex: 1, fontSize: 13 },
  cancel: { color: theme.accent, fontWeight: "700" },
});
