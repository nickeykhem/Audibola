// ItemId.swift — port of src/solo/itemid.js (+ its use of b64.js).
// "tbab:" ids are base64url(JSON.stringify(payload)) — the JSON key ORDER and
// the omission of undefined keys decide byte-equality across devices, so the
// JSON string is built by hand here (never with JSONEncoder, which sorts or
// hashes keys). Payload order mirrors the JS object literal: h,m,u,n,f,b,s,d.
// Archive items use "arv:" with payload order {a,n}.
import Foundation

/// An item that can be turned into a "tbab:" id (the fields engine.js feeds
/// encodeItemId for AudiobookBay/TorBox torrents).
public struct TorrentItem {
  public var infohash: String?
  public var magnet: String?
  public var torrentUrl: String?
  public var name: String?
  public var format: String?
  public var bitrate: String?
  public var size: Double?
  public var detailUrl: String?
  public init(infohash: String? = nil, magnet: String? = nil, torrentUrl: String? = nil,
              name: String? = nil, format: String? = nil, bitrate: String? = nil,
              size: Double? = nil, detailUrl: String? = nil) {
    self.infohash = infohash; self.magnet = magnet; self.torrentUrl = torrentUrl
    self.name = name; self.format = format; self.bitrate = bitrate
    self.size = size; self.detailUrl = detailUrl
  }
}

public enum ItemId {
  static let idPrefix = "tbab:"
  static let arPrefix = "arv:"

  /// JSON.stringify string escaping (JSON.stringify escapes only ", \, the
  /// six named controls and other C0 controls as lowercase \u00xx; every
  /// other scalar — including non-ASCII — is emitted raw).
  static func jsonString(_ s: String) -> String {
    var out = ""
    for u in s.unicodeScalars {
      switch u {
      case "\"": out += "\\\""
      case "\\": out += "\\\\"
      case "\u{08}": out += "\\b"
      case "\u{0C}": out += "\\f"
      case "\n": out += "\\n"
      case "\r": out += "\\r"
      case "\t": out += "\\t"
      default:
        if u.value < 0x20 { out += String(format: "\\u%04x", u.value) }
        else { out.unicodeScalars.append(u) }
      }
    }
    return out
  }

  /// encodeItemId in itemid.js. JS semantics kept exactly: `h:`/`n:` omit
  /// only when undefined; every `|| undefined` field also drops "", 0 and nil.
  public static func encode(_ item: TorrentItem) -> String {
    var parts: [String] = []
    func putStringTruthy(_ key: String, _ v: String?) {
      if let v, !v.isEmpty { parts.append("\"\(key)\":\"\(jsonString(v))\"") }
    }
    if let h = item.infohash { parts.append("\"h\":\"\(jsonString(h))\"") }
    putStringTruthy("m", item.magnet)
    putStringTruthy("u", item.torrentUrl)
    if let n = item.name { parts.append("\"n\":\"\(jsonString(n))\"") }
    putStringTruthy("f", item.format)
    putStringTruthy("b", item.bitrate)
    if let s = item.size, s != 0 {
      // JS numbers serialize via JSON.stringify: integers without ".0".
      let num = s == s.rounded() && abs(s) < 1e15 ? String(Int64(s)) : String(s)
      parts.append("\"s\":\(num)")
    }
    putStringTruthy("d", item.detailUrl)
    let json = "{" + parts.joined(separator: ",") + "}"
    return idPrefix + B64.bytesToB64url(Data(json.utf8))
  }

  /// encodeArchiveItemId in itemid.js (payload order {a,n}).
  public static func encodeArchive(archiveId: String, name: String?) -> String {
    var parts = ["\"a\":\"\(jsonString(archiveId))\""]
    if let n = name { parts.append("\"n\":\"\(jsonString(n))\"") }
    let json = "{" + parts.joined(separator: ",") + "}"
    return arPrefix + B64.bytesToB64url(Data(json.utf8))
  }

  /// Decoded form of either prefix (decodeItemId in itemid.js).
  public struct Decoded {
    public var archiveId: String? = nil
    public var name: String? = nil
    public var infohash: String? = nil
    public var magnet: String? = nil
    public var torrentUrl: String? = nil
    public var format: String? = nil
    public var bitrate: String? = nil
    public var size: Double? = nil
    public var detailUrl: String? = nil
    public var legacyComic = false
    public init() {}
  }

  public static func decode(_ id: String) -> Decoded? {
    if id.hasPrefix(arPrefix) {
      guard let data = B64.b64urlToBytes(String(id.dropFirst(arPrefix.count))),
            let obj = (try? JSONSerialization.jsonObject(with: data)) as? JSONDict,
            let a = asStr(obj["a"]) else { return nil }
      var d = Decoded()
      d.archiveId = a
      d.name = asStr(obj["n"]) ?? a
      return d
    }
    guard id.hasPrefix(idPrefix),
          let data = B64.b64urlToBytes(String(id.dropFirst(idPrefix.count))),
          let obj = (try? JSONSerialization.jsonObject(with: data)) as? JSONDict else { return nil }
    var d = Decoded()
    d.infohash = asStr(obj["h"])
    d.magnet = asStr(obj["m"])
    d.torrentUrl = asStr(obj["u"])
    d.name = asStr(obj["n"])
    d.format = asStr(obj["f"])
    if let s = asStr(obj["b"]) { d.bitrate = s }
    else if let n = asNum(obj["b"]) { d.bitrate = String(Int64(n)) }
    d.size = asNum(obj["s"])
    d.detailUrl = asStr(obj["d"])
    // legacyComic: obj.t === "c" || obj.p === "m" (pre-3.0 library entries)
    d.legacyComic = asStr(obj["t"]) == "c" || asStr(obj["p"]) == "m"
    return d
  }
}
