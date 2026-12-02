// Vectors.swift — GENERATED cross-check oracle. The base64url strings below
// were computed with Python's base64 module (an implementation independent
// of Swift) from the EXACT JSON payload strings encodeItemId /
// encodeArchiveItemId must produce via JSON.stringify: key order
// h,m,u,n,f,b,s,d (archive: a,n), undefined keys omitted, NO padding,
// URL-safe alphabet. Source of truth: src/solo/itemid.js + src/solo/b64.js.
@testable import Audibola

enum KnownVectors {
  // payload: {"h":"abc","n":"Test"} — m/u/f/b/s/d omitted (undefined)
  static let tbabBasic = #"eyJoIjoiYWJjIiwibiI6IlRlc3QifQ"#
  // payload: {"a":"testbook","n":"Test Book"}
  static let arvBasic = #"eyJhIjoidGVzdGJvb2siLCJuIjoiVGVzdCBCb29rIn0"#
  // payload: {"h":"HASH123","m":"magnet:?xt=1","n":"日式 サウンド 🎧","f":"MP3","d":"https://x.y/z"}
  // (key order enforced: m before n, d last)
  static let tbabUnicode = #"eyJoIjoiSEFTSDEyMyIsIm0iOiJtYWduZXQ6P3h0PTEiLCJuIjoi5pel5byPIOOCteOCpuODs-ODiSDwn46nIiwiZiI6Ik1QMyIsImQiOiJodHRwczovL3gueS96In0"#
  // archiveSearchParams("moby dick") — exact expected URL (scope 0, page 1)
  static let searchURL0 = #"https://archive.org/advancedsearch.php?q=(collection%3A(%22librivoxaudio%22%20OR%20%22audio_bookporch%22))%20AND%20title%3A(moby%20dick)&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator&fl%5B%5D=year&rows=24&start=0&sort%5B%5D=identifier&output=json"#
}
