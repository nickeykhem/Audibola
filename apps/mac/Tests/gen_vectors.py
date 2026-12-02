#!/usr/bin/env python3
# Generates Vectors.swift for the Audibola Mac test target.
# Payloads are built from code points so no quote token can be altered in
# transit; base64url comes from Python's base64 module (independent oracle).
import base64, pathlib

Q = chr(34)          # double quote
LB, RB = chr(123), chr(125)

def payload_torrent(infohash=None, magnet=None, name=None, fmt=None, detail=None):
    parts = []
    if infohash is not None: parts.append(Q + "h" + Q + ":" + Q + infohash + Q)
    if magnet is not None: parts.append(Q + "m" + Q + ":" + Q + magnet + Q)
    if name is not None: parts.append(Q + "n" + Q + ":" + Q + name + Q)
    if fmt is not None: parts.append(Q + "f" + Q + ":" + Q + fmt + Q)
    if detail is not None: parts.append(Q + "d" + Q + ":" + Q + detail + Q)
    return LB + ",".join(parts) + RB

def payload_archive(a, n):
    return LB + Q + "a" + Q + ":" + Q + a + Q + "," + Q + "n" + Q + ":" + Q + n + Q + RB

def b64u(s):
    return base64.urlsafe_b64encode(s.encode("utf-8")).decode().rstrip("=")

def jsenc(s):
    out = ""
    for b in s.encode("utf-8"):
        c = chr(b)
        if c.isalnum() or c in "-_.!~*'()":
            out += c
        else:
            out += "%%%02X" % b
    return out

p1 = payload_torrent(infohash="abc", name="Test")
assert len(p1) == 22, repr(p1)
p2 = payload_archive("testbook", "Test Book")
p3 = payload_torrent(infohash="HASH123", magnet="magnet:?xt=1",
                     name="\u65e5\u5f0f \u30b5\u30a6\u30f3\u30c9 \U0001F3A7",
                     fmt="MP3", detail="https://x.y/z")
tpl = "(collection:(" + Q + "librivoxaudio" + Q + " OR " + Q + "audio_bookporch" + Q + ")) AND title:(moby dick)"
url0 = ("https://archive.org/advancedsearch.php?q=" + jsenc(tpl) +
        "&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator&fl%5B%5D=year" +
        "&rows=24&start=0&sort%5B%5D=identifier&output=json")

v1, v2, v3 = b64u(p1), b64u(p2), b64u(p3)
assert len(v1) == 30, len(v1)
assert len(v2) == 43, len(v2)  # 32-byte payload → 43 base64url chars
assert "%22" in url0 and " AND " not in url0

out = pathlib.Path(__file__).parent / "AudibolaTests" / "Vectors.swift"
out.write_text(
"""// Vectors.swift — GENERATED cross-check oracle. The base64url strings below
// were computed with Python's base64 module (an implementation independent
// of Swift) from the EXACT JSON payload strings encodeItemId /
// encodeArchiveItemId must produce via JSON.stringify: key order
// h,m,u,n,f,b,s,d (archive: a,n), undefined keys omitted, NO padding,
// URL-safe alphabet. Source of truth: src/solo/itemid.js + src/solo/b64.js.
@testable import Audibola

enum KnownVectors {
  // payload: {"h":"abc","n":"Test"} — m/u/f/b/s/d omitted (undefined)
  static let tbabBasic = #%s#
  // payload: {"a":"testbook","n":"Test Book"}
  static let arvBasic = #%s#
  // payload: {"h":"HASH123","m":"magnet:?xt=1","n":"日式 サウンド 🎧","f":"MP3","d":"https://x.y/z"}
  // (key order enforced: m before n, d last)
  static let tbabUnicode = #%s#
  // archiveSearchParams("moby dick") — exact expected URL (scope 0, page 1)
  static let searchURL0 = #%s#
}
""" % ('"' + v1 + '"', '"' + v2 + '"', '"' + v3 + '"', '"' + url0 + '"'))
print("generated", out.name, "v1len", len(v1), "url0len", len(url0))
