// TorBoxAPI.swift — port of src/solo/torbox.js (the paths the Mac needs:
// checkcached / mylist / createtorrent / requestdl / downloads listing — the
// phone's download plumbing is skipped). API base + Bearer header identical.
import Foundation

public struct StreamFile: Identifiable, Equatable {
  public var id: String { url }
  public var title: String
  public var url: String
  public var filename: String
  public var size: Int64?
  public init(title: String, url: String, filename: String, size: Int64? = nil) {
    self.title = title; self.url = url; self.filename = filename; self.size = size
  }
}

public struct ResolveResult {
  public var ready: Bool
  public var instantBlocked: Bool
  public var status: String
  public var files: [StreamFile]
  public init(ready: Bool, instantBlocked: Bool = false, status: String, files: [StreamFile]) {
    self.ready = ready; self.instantBlocked = instantBlocked; self.status = status; self.files = files
  }
}

enum TorBox {
  static let apiBase = "https://api.torbox.app/v1/api"

  /// tb() in torbox.js. Query pairs are encodeURIComponent'd exactly like JS;
  /// `apiKey == nil` means no Authorization header (requestdl passes null).
  private static func tb(_ path: String, _ apiKey: String?, method: String = "GET",
                         query: [(String, String)] = [], body: Data? = nil,
                         contentType: String? = nil) async throws -> JSONDict {
    var url = apiBase + path
    let pairs = query.map { "\(jsURIComponent($0.0))=\(jsURIComponent($0.1))" }
    if !pairs.isEmpty { url += "?" + pairs.joined(separator: "&") }
    guard let u = URL(string: url) else { throw APIError.http(0, "bad url: \(url)") }
    var req = URLRequest(url: u)
    req.httpMethod = method
    if let apiKey { req.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization") }
    if let contentType { req.setValue(contentType, forHTTPHeaderField: "Content-Type") }
    req.httpBody = body
    let (data, _) = try await httpClient.data(for: req)
    guard let json = try? JSONSerialization.jsonObject(with: data) as? JSONDict else {
      throw APIError.http(0, "TorBox returned non-JSON")
    }
    return json // { success, error, detail, data }
  }

  static func isAudioFile(_ name: String?) -> Bool {
    let lower = (name ?? "").lowercased()
    return [".mp3", ".mp4", ".m4a", ".m4b", ".m4p", ".flac", ".ogg", ".opus",
            ".aac", ".wav", ".wma", ".alac", ".aiff", ".ape"].contains { lower.hasSuffix($0) }
  }

  private static let infohashRe = try! RX("xt=urn:btih:([0-9a-zA-Z]+)", [.caseInsensitive])

  static func infohashFromMagnet(_ magnet: String?) -> String? {
    guard let magnet, let m = infohashRe.first(magnet) else { return nil }
    return RX.g(m, magnet, 1)?.lowercased()
  }

  static let fallbackTrackers = [
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://tracker.openbittorrent.com:6969/announce",
    "udp://exodus.desync.com:6969/announce",
  ]

  /// magnetFromInfohash in torbox.js.
  static func magnetFromInfohash(_ infohash: String, _ name: String?) -> String {
    let dn = name.map { "&dn=\(jsURIComponent($0))" } ?? ""
    let tr = fallbackTrackers.map { "&tr=\(jsURIComponent($0))" }.joined()
    return "magnet:?xt=urn:btih:\(infohash)\(dn)\(tr)"
  }

  /// checkCachedMany: GET /torrents/checkcached (a GET with a comma-joined
  /// hash query — not a POST), 50 hashes at a time, data keys = cached
  /// hashes. Per-batch failures are swallowed exactly like the JS.
  static func checkCachedMany(_ apiKey: String, _ hashes: [String]) async -> Set<String> {
    var cached = Set<String>()
    var seen = Set<String>()
    var uniq: [String] = []
    for h in hashes { let l = h.lowercased(); if seen.insert(l).inserted { uniq.append(l) } }
    var i = 0
    while i < uniq.count {
      let part = Array(uniq[i..<min(i + 50, uniq.count)])
      i += 50
      do {
        let json = try await tb("/torrents/checkcached", apiKey, query: [
          ("hash", part.joined(separator: ",")), ("format", "object"), ("list_files", "false"),
        ])
        if (json["success"] as? Bool) == true, let data = asDict(json["data"]) {
          for k in data.keys { cached.insert(k.lowercased()) }
        }
      } catch { /* cache status is non-critical */ }
    }
    return cached
  }

  /// listAccountHashes — the shared TorBox download ledger (feeds the sync
  /// "downloaded elsewhere" hint; sync.js loadAccountHashes).
  static func listAccountHashes(_ apiKey: String, maxPages: Int = 10) async throws -> Set<String> {
    var hashes = Set<String>()
    for page in 1...maxPages {
      let json = try await tb("/downloads/", apiKey, query: [("page", "\(page)"), ("limit", "100")])
      let torrents = (asDict(json["data"])?["torrents"]).flatMap(asArray) ?? []
      for t in torrents.compactMap(asDict) {
        if let h = asStr(t["info_hash"]) { hashes.insert(h.lowercased()) }
      }
      if torrents.count < 100 { break }
    }
    return hashes
  }

  /// validateKey: one tiny mylist call; the success flag decides.
  static func validateKey(_ apiKey: String) async -> Bool {
    do {
      let json = try await tb("/torrents/mylist", apiKey, query: [("limit", "1"), ("bypass_cache", "false")])
      return (json["success"] as? Bool) == true
    } catch { return false }
  }

  /// createTorrent: POST multipart { magnet, seed, add_only_if_cached? }.
  static func createTorrent(_ apiKey: String, _ magnet: String, addOnlyIfCached: Bool = false) async throws -> JSONDict {
    let boundary = "----audibola\(jsNow())"
    var body = Data()
    func field(_ name: String, _ value: String) {
      body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".utf8))
    }
    field("magnet", magnet)
    field("seed", "1")
    if addOnlyIfCached { field("add_only_if_cached", "true") }
    body.append(Data("--\(boundary)--\r\n".utf8))
    let json = try await tb("/torrents/createtorrent", apiKey, method: "POST",
                            body: body, contentType: "multipart/form-data; boundary=\(boundary)")
    if (json["success"] as? Bool) != true {
      if asStr(json["error"]) == "DUPLICATE_ITEM", let data = asDict(json["data"]) { return data }
      throw APIError.http(0, asStr(json["detail"]) ?? "createTorrent failed")
    }
    return asDict(json["data"]) ?? [:]
  }

  private static func getMyList(_ apiKey: String, id: Int64? = nil) async throws -> [JSONDict] {
    var query: [(String, String)] = [("bypass_cache", "true")]
    if let id { query.append(("id", "\(id)")) }
    let json = try await tb("/torrents/mylist", apiKey, query: query)
    guard (json["success"] as? Bool) == true else { return [] }
    if let arr = asArray(json["data"]) { return arr.compactMap(asDict) }
    if let one = asDict(json["data"]) { return [one] } // ?id= answers with one object
    return []
  }

  private static func filesReady(_ t: JSONDict) -> Bool {
    (t["download_present"] as? Bool) == true || (t["download_finished"] as? Bool) == true
      || ((t["files"]).flatMap(asArray)?.count ?? 0) > 0
  }

  /// JS comparator: (filesReady(b)-filesReady(a)) || (progress(b)-progress(a))
  /// — ready copies first, then the most-progressed.
  private static func pickByHash(_ list: [JSONDict], _ hash: String) -> JSONDict? {
    let target = hash.lowercased()
    return list
      .filter { (asStr($0["hash"]) ?? "").lowercased() == target }
      .sorted { a, b in
        let ra = filesReady(a) ? 1 : 0, rb = filesReady(b) ? 1 : 0
        if ra != rb { return ra > rb }
        return (asNum(a["progress"]) ?? 0) > (asNum(b["progress"]) ?? 0)
      }
      .first
  }

  // ---- same-book ready-copy detection (sameBook in torbox.js) ----
  static let nameNoise: Set<String> = [
    "the", "a", "an", "of", "and", "by", "read", "narrated", "unabridged", "abridged", "audiobook", "audiobooks",
    "audio", "book", "mp3", "m4b", "m4a", "aac", "flac", "ogg", "opus", "kbps", "khz", "vbr", "cbr", "retail", "complete",
    "32", "48", "56", "62", "64", "96", "128", "192", "256", "320",
  ]
  static let yearRe = try! RX("^(19|20)\\d\\d$")
  static let kbitRe = try! RX("^\\d+(kbps|khz|k)$")
  static let nonAlnum = try! RX("[^a-z0-9]+")

  /// JS .replace(/^0+(\d)/, "$1").
  private static func stripLeadingZeros(_ w: String) -> String {
    var rest = Substring(w)
    var zeros = 0
    while rest.first == "0" { zeros += 1; rest = rest.dropFirst() }
    guard zeros > 0, let c = rest.first, c.isASCII, c.isNumber else { return w }
    return String(rest)
  }

  /// nameWords in torbox.js. JS does NFKD + strip U+0300–036F; Swift's NFD
  /// decomposition covers the accent case (documented micro-deviation).
  static func nameWords(_ text: String?) -> [String] {
    let lowered = (text ?? "").lowercased()
      .decomposedStringWithCanonicalMapping
      .unicodeScalars
      .filter { !((0x300...0x36f).contains($0.value)) }
    var s = ""
    for u in lowered { s.unicodeScalars.append(u) }
    s = s.replacingOccurrences(of: "'", with: "").replacingOccurrences(of: "\u{2019}", with: "")
    return nonAlnum.split(s)
      .map(stripLeadingZeros)
      .filter { w in !w.isEmpty && !nameNoise.contains(w) && yearRe.first(w) == nil && kbitRe.first(w) == nil }
  }

  static func sameBook(_ itemName: String, _ torrentName: String) -> Bool {
    let parts = parseNameParts(itemName)
    let want = nameWords(parts.title)
    if want.isEmpty { return false }
    let have = Set(nameWords(torrentName))
    if !want.allSatisfy({ have.contains($0) }) { return false }
    let allowed = Set(want).union(nameWords(parts.author ?? ""))
    let extra = have.subtracting(allowed)
    return extra.count <= 1 && !extra.contains { !$0.isEmpty && $0.allSatisfy { $0.isASCII && $0.isNumber } }
  }

  private static func readyCopyOf(_ list: [JSONDict], _ name: String?, _ hash: String?) -> JSONDict? {
    guard let name, !name.isEmpty else { return nil }
    let own = (hash ?? "").lowercased()
    return list.first { t in
      filesReady(t) && (asStr(t["hash"]) ?? "").lowercased() != own && sameBook(name, asStr(t["name"]) ?? "")
    }
  }

  /// waitingStatus in torbox.js — user-facing text when a torrent isn't ready.
  static func waitingStatus(_ t: JSONDict) -> String {
    let pct = asNum(t["progress"]).map { " (\(Int(($0 * 100).rounded()))%)" } ?? ""
    let raw = asStr(t["download_state"]) ?? ""
    let state = raw.lowercased()
    if (try! RX("stalled|no seed")).first(state) != nil {
      return "Stalled on TorBox\(pct): nobody is sharing this upload right now. Try another search result, or check back later."
    }
    if state.contains("meta") { return "TorBox is fetching this torrent's details. Try again shortly." }
    if state.contains("queued") { return "Queued on TorBox\(pct). It starts when one of your download slots frees up." }
    if state.contains("paused") { return "Paused on TorBox\(pct). Resume it on torbox.app." }
    if (try! RX("error|fail|expired")).first(state) != nil {
      return "TorBox couldn't download this upload (\(raw)). Try another search result."
    }
    return "Downloading on TorBox\(pct). Try again shortly."
  }

  /// formatBytes in torbox.js — same units, same rounding rule.
  public static func formatBytes(_ bytes: Double) -> String {
    if bytes <= 0 { return "" }
    let units = ["B", "KB", "MB", "GB", "TB"]
    var n = bytes
    var i = 0
    while n >= 1024 && i < units.count - 1 { n /= 1024; i += 1 }
    return String(format: i == 0 || n >= 10 ? "%.0f %@" : "%.1f %@", n, units[i])
  }

  /// requestdl returns the stream URL as json.data. NOTE: JS calls tb() with
  /// apiKey = null — the token travels in the query string, no Bearer header.
  private static func requestDownloadLink(_ apiKey: String, _ torrentId: String, _ fileId: String) async throws -> String {
    let json = try await tb("/torrents/requestdl", nil, query: [
      ("token", apiKey), ("torrent_id", torrentId), ("file_id", fileId), ("redirect", "false"),
    ])
    guard (json["success"] as? Bool) == true, let url = asStr(json["data"]) else {
      throw APIError.http(0, asStr(json["detail"]) ?? "requestdl failed")
    }
    return url
  }

  private static func checkCachedOne(_ apiKey: String, _ hash: String) async throws -> Bool {
    let json = try await tb("/torrents/checkcached", apiKey, query: [
      ("hash", hash.lowercased()), ("format", "object"), ("list_files", "false"),
    ])
    return (json["success"] as? Bool) == true && ((asDict(json["data"]))?.isEmpty == false)
  }

  /// resolveStreams in torbox.js: ensure the book is on TorBox, then list
  /// playable files with stream URLs. instantOnly refuses to ask TorBox to
  /// fetch cold torrents unless forceAdd overrides.
  static func resolveStreams(_ apiKey: String, _ item: ItemId.Decoded,
                             instantOnly: Bool = false, forceAdd: Bool = false) async throws -> ResolveResult {
    var hash = item.infohash.map { $0.lowercased() } ?? infohashFromMagnet(item.magnet)
    var magnet = item.magnet
    if (hash ?? "").isEmpty && (magnet ?? "").isEmpty {
      throw APIError.http(0, "No infohash or magnet for this book")
    }
    if (magnet ?? "").isEmpty, let h = hash { magnet = magnetFromInfohash(h, item.name) }

    let list = try await getMyList(apiKey)
    var torrent = hash.flatMap { pickByHash(list, $0) }

    let copy = (torrent.map(filesReady) ?? false) ? nil : readyCopyOf(list, item.name, hash)
    if let copy {
      if torrent != nil {
        torrent = copy
      } else {
        // JS short-circuits: `hash && (await checkCachedOne(...))`
        var cachedOne = false
        if let hash { cachedOne = (try? await checkCachedOne(apiKey, hash)) ?? false }
        if !cachedOne { torrent = copy }
      }
    }

    if torrent == nil && instantOnly && !forceAdd, let h = hash {
      let cached = (try? await checkCachedOne(apiKey, h)) ?? false
      if !cached {
        return ResolveResult(ready: false, instantBlocked: true,
                             status: "Not cached on TorBox (instant-only mode).", files: [])
      }
    }

    if torrent == nil {
      let added = try await createTorrent(apiKey, magnet ?? "", addOnlyIfCached: instantOnly && !forceAdd)
      if let id = asNum(added["torrent_id"]) {
        torrent = try await getMyList(apiKey, id: Int64(id)).first
      }
      if torrent == nil {
        let knownHash = hash ?? asStr(added["hash"]).map { $0.lowercased() }
        if let knownHash { torrent = pickByHash(try await getMyList(apiKey), knownHash) }
      }
    }
    guard let torrent else {
      return ResolveResult(ready: false, status: "Queued on TorBox. Try again shortly.", files: [])
    }
    hash = { () -> String in
      // JS: (torrent.hash || hash || "").toLowerCase() — empty falls through.
      let th = (asStr(torrent["hash"]) ?? "").isEmpty ? nil : asStr(torrent["hash"])
      return (th ?? hash ?? "").lowercased()
    }()

    if !filesReady(torrent) {
      return ResolveResult(ready: false, status: waitingStatus(torrent), files: [])
    }

    let matched = ((torrent["files"]).flatMap(asArray) ?? []).compactMap(asDict)
      .filter { isAudioFile(asStr($0["name"]) ?? asStr($0["short_name"])) }
      .sorted { naturalNameCompare(asStr($0["name"]) ?? "", asStr($1["name"]) ?? "") }

    struct FR { let filename: String; let url: String; let size: Int64? }
    let torrentId = asStr(torrent["id"]) ?? asNum(torrent["id"]).map { String(Int64($0)) } ?? ""
    // pLimit(6) via the shared limiter; per-file failures drop the file
    // (the JS catch returns null), so a requestdl hiccup never sinks the book.
    let ops: [() async throws -> FR?] = matched.map { file in
      {
        let raw = (asStr(file["short_name"]) ?? asStr(file["name"])) ?? ""
        let filename = raw.split(separator: "/").last.map(String.init) ?? ""
        let fileId = asStr(file["id"]) ?? asNum(file["id"]).map { String(Int64($0)) } ?? ""
        let url = try await requestDownloadLink(apiKey, torrentId, fileId)
        let size = asNum(file["size"])
        return FR(filename: filename, url: url, size: (size ?? 0) > 0 ? Int64(size!) : nil)
      }
    }
    let resolved = await pLimit(6, ops)
    let files = resolved.compactMap { $0 ?? nil }
    if files.isEmpty {
      return ResolveResult(ready: false, status: "No audio files found in this torrent.", files: [])
    }
    return ResolveResult(ready: true, status: "ok",
                         files: files.map { StreamFile(title: $0.filename, url: $0.url, filename: $0.filename, size: $0.size) })
  }

  /// "Find eBook" Pirate-Bay path: make sure the torrent is on TorBox and
  /// return a download link for its LARGEST ebook-shaped file. Reuses the
  /// audio resolver's plumbing but the ebook extension filter.
  static func ebookDownload(apiKey: String, magnet: String) async throws -> StreamFile {
    let hash = infohashFromMagnet(magnet)
    let list = try await getMyList(apiKey)
    var torrent = hash.flatMap { pickByHash(list, $0) }
    if torrent == nil {
      let added = try await createTorrent(apiKey, magnet, addOnlyIfCached: false)
      if let id = asNum(added["torrent_id"]) {
        torrent = try await getMyList(apiKey, id: Int64(id)).first
      }
      if torrent == nil, let hash { torrent = pickByHash(try await getMyList(apiKey), hash.lowercased()) }
    }
    guard let torrent else { throw APIError.http(0, "Queued on TorBox. Try again shortly.") }
    guard filesReady(torrent) else { throw APIError.http(0, waitingStatus(torrent)) }

    let ebookExts: Set<String> = ["epub", "mobi", "azw3", "lit", "pdb", "fb2", "pdf", "txt"]
    let matched = ((torrent["files"]).flatMap(asArray) ?? []).compactMap(asDict)
      .filter { f in
        let n = ((asStr(f["short_name"]) ?? asStr(f["name"])) ?? "").lowercased()
        return ebookExts.contains((n as NSString).pathExtension)
      }
      .sorted { (asNum($0["size"]) ?? 0) > (asNum($1["size"]) ?? 0) }
    guard let top = matched.first else {
      throw APIError.http(0, "No ebook file in this torrent.")
    }
    let torrentId = asStr(torrent["id"]) ?? asNum(torrent["id"]).map { String(Int64($0)) } ?? ""
    let fileId = asStr(top["id"]) ?? asNum(top["id"]).map { String(Int64($0)) } ?? ""
    let raw = (asStr(top["short_name"]) ?? asStr(top["name"])) ?? "book.epub"
    let filename = raw.split(separator: "/").last.map(String.init) ?? "book.epub"
    let url = try await requestDownloadLink(apiKey, torrentId, fileId)
    let size = asNum(top["size"])
    return StreamFile(title: filename, url: url, filename: filename,
                      size: (size ?? 0) > 0 ? Int64(size!) : nil)
  }
}
