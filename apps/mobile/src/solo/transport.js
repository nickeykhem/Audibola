// src/solo/transport.js — HTML fetching for AudiobookBay with a Cloudflare
// escape hatch. Plain fetch is tried first (fast path). If the response looks
// like a Cloudflare challenge, the app can hand the URL to a registered
// WebView handler (an embedded browser where the user solves the challenge —
// a checkbox tap — and the page HTML is read back from the solved session).
import { withRetry } from "./cache";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0 Safari/537.36";

export const CHALLENGE_MARKERS = /cf-browser-verification|just a moment|challenge-platform|cf-chl|attention required/i;

let challengeHandler = null; // async (url) => html | null   (set by RN glue)
const webviewPreferred = new Map(); // domain -> expiry ts (challenge solved here recently)
const PREFER_MS = 5 * 60 * 1000;

export function setChallengeHandler(fn) {
  challengeHandler = fn;
}

function domainOf(url) {
  const m = /^https?:\/\/([^/]+)/i.exec(url);
  return m ? m[1].toLowerCase() : url;
}

export function preferWebview(url) {
  const exp = webviewPreferred.get(domainOf(url)) || 0;
  return exp > Date.now();
}

function rememberWebview(url) {
  webviewPreferred.set(domainOf(url), Date.now() + PREFER_MS);
}

async function plainFetchText(url, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": BROWSER_UA, Accept: "text/html" },
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok && !CHALLENGE_MARKERS.test(text)) {
      throw Object.assign(new Error(`HTTP ${res.status} for ${url}`), { hard: true });
    }
    return { text, challenged: CHALLENGE_MARKERS.test(text) };
  } finally {
    clearTimeout(t);
  }
}

// Fetch a page as HTML. Throws with a readable .message when both the fast
// path and the WebView escape hatch fail (never returns a challenge page).
export async function fetchHtml(url, { timeoutMs = 15000, allowWebview = true } = {}) {
  if (!allowWebview) {
    const r = await plainFetchText(url, timeoutMs);
    if (r.challenged) throw new Error("AudiobookBay is behind a Cloudflare challenge right now.");
    return r.text;
  }

  // 1) WebView-preferred: the challenge was just solved on this domain.
  if (preferWebview(url) && challengeHandler) {
    const html = await runHandler(url);
    if (html) return html;
  }

  // 2) Plain fetch. Two DIFFERENT failures must not be conflated:
  //    - response RECEIVED but it's a Cloudflare interstitial → a browser CAN
  //      solve it → use the escape hatch.
  //    - connection REFUSED / DNS / TLS / timeout → the host is simply
  //      unreachable on this network (ISP or geo block). A browser can't fix
  //      that either, so fail fast and say so. Do NOT launch a WebView.
  let realChallenge = false;
  try {
    const r = await withRetry(() => plainFetchText(url, timeoutMs), { retries: 1, baseDelayMs: 500 });
    if (!r.challenged) return r.text;
    realChallenge = true; // we got bytes back; they were a Cloudflare page
  } catch (err) {
    if (err && err.hard) throw err; // server answered with a real HTTP error
    throw Object.assign(
      new Error("AudiobookBay is unreachable from this network (the connection is blocked — this is not a Cloudflare check, so there is nothing to solve)."),
      { unreachable: true }
    );
  }

  // 3) Escape hatch — only for a genuine challenge page a browser can clear.
  if (realChallenge && challengeHandler) {
    const html = await runHandler(url);
    if (html) {
      rememberWebview(url);
      return html;
    }
    throw new Error("Couldn't get past AudiobookBay's Cloudflare check. Tap 'Solve check' again or retry shortly.");
  }
  throw new Error("AudiobookBay is behind a Cloudflare challenge and no browser is attached to solve it.");
}

async function runHandler(url) {
  try {
    const html = await challengeHandler(url);
    if (typeof html === "string" && html.length > 200 && !CHALLENGE_MARKERS.test(html.slice(0, 4000))) return html;
    return null;
  } catch (_) {
    return null;
  }
}

// JSON GET for key-less APIs (TorBox responses are JSON; covers are JSON).
export async function fetchJson(url, { timeoutMs = 12000, headers } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    const j = await res.json().catch(() => null);
    if (!res.ok && !j) throw new Error(`HTTP ${res.status} for ${url}`);
    return j;
  } finally {
    clearTimeout(t);
  }
}
