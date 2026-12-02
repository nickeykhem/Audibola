// src/solo/itemid.js — same "tbab:" payload the server uses, ported RN-safe.
// "arv:" is the solo-only Archive.org prefix (direct-file books, no torrent).
import { bytesToB64url, b64urlToBytes, utf8Bytes, bytesToUtf8 } from "./b64";

const ID_PREFIX = "tbab:";
const AR_PREFIX = "arv:";

export function encodeItemId(item) {
  const payload = {
    h: item.infohash,
    m: item.magnet || undefined,
    u: item.torrentUrl || undefined,
    n: item.name,
    f: item.format || undefined,
    b: item.bitrate || undefined,
    s: item.size || undefined,
    d: item.detailUrl || undefined, // lazy Discover rows hydrate via this
  };
  return ID_PREFIX + bytesToB64url(utf8Bytes(JSON.stringify(payload)));
}

export function encodeArchiveItemId(item) {
  const payload = { a: item.archiveId, n: item.name };
  return AR_PREFIX + bytesToB64url(utf8Bytes(JSON.stringify(payload)));
}

export function decodeItemId(id) {
  if (!id) return null;
  if (id.startsWith(AR_PREFIX)) {
    try {
      const obj = JSON.parse(bytesToUtf8(b64urlToBytes(id.slice(AR_PREFIX.length))));
      return obj && obj.a ? { archiveId: obj.a, name: obj.n || obj.a } : null;
    } catch (_) {
      return null;
    }
  }
  if (!id.startsWith(ID_PREFIX)) return null;
  try {
    const obj = JSON.parse(bytesToUtf8(b64urlToBytes(id.slice(ID_PREFIX.length))));
    return {
      infohash: obj.h,
      magnet: obj.m,
      torrentUrl: obj.u,
      name: obj.n,
      format: obj.f,
      bitrate: obj.b,
      size: obj.s,
      detailUrl: obj.d,
      legacyComic: obj.t === "c" || obj.p === "m",
    };
  } catch (_) {
    return null;
  }
}
