// ArchiveAPI.swift — port of src/solo/archiveorg.js. Archive.org serves audio
// directly over HTTPS with Range support, so archive items are "always
// instant" on the Mac player (engine.js finalize marks them cached=true for
// the ⚡ badge and sorts them below the (phone-only) torrent rows).
import Foundation

public struct ArchiveSeed {
  public var identifier: String
  public var title: String
  public var creator: String?
  public var year: String?
  public init(identifier: String, title: String, creator: String? = nil, year: String? = nil) {
    self.identifier = identifier; self.title = title; self.creator = creator; self.year = year
  }
}

public struct ArchiveFile {
  public var name: String
  public var url: String
  public var size: Int64
  public init(name: String, url: String, size: Int64) {
    self.name = name; self.url = url; self.size = size
  }
}

/// One expanded, playable Archive.org item — expandArchiveItem's return
/// shape: { name, archiveId, size, format, bitrate, files }.
public struct ArchiveItem {
  public var name: String
  public var archiveId: String
  public var size: Int64
  public var format: String
  public var files: [ArchiveFile]
  public init(name: String, archiveId: String, size: Int64, format: String, files: [ArchiveFile]) {
    self.name = name; self.archiveId = archiveId; self.size = size; self.format = format; self.files = files
  }
}

public enum ArchiveAPI {
  // Regexes kept verbatim from archiveorg.js.
  static let audExt = try! RX("\\.(m4b|m4a|mp3|flac|ogg|oga)$", [.caseInsensitive])
  static let singleFileExt = try! RX("\\.m4b$", [.caseInsensitive])
  static let junkName = try! RX("_(ads|slaunch|lame|log|txt)", [.caseInsensitive])
  static let variousCreator = try! RX("^(various|unknown)$", [.caseInsensitive])
  static let extTail = try! RX("\\.([a-z0-9]+)$", [.caseInsensitive])

  /// Scopes, most precise first (verbatim; LibriVox title scope keeps noise
  /// down, the subject scope catches non-LibriVox uploads).
  static let scopes = [
    "(collection:(\"librivoxaudio\" OR \"audio_bookporch\")) AND title:({q})",
    "mediatype:audio AND subject:(\"audiobooks\" OR \"dramatic readings\") AND title:({q})",
  ]

  static let searchCache = TTLCache<JSONDict?>(ttlMs: 5 * 60 * 1000, maxEntries: 60)
  static let metaCache = TTLCache<JSONDict?>(ttlMs: 60 * 60 * 1000, maxEntries: 400)

  /// sanitizeQuery: drop every char outside \p{L}\p{N}\s and apostrophe →
  /// space, collapse space runs, trim.
  public static func sanitizeQuery(_ q: String) -> String {
    var out = ""
    for u in q.unicodeScalars {
      let ch = Character(u)
      if ch.isLetter || ch.isNumber || u == "'" || CharacterSet.whitespaces.contains(u) {
        out.unicodeScalars.append(u)
      } else {
        out += " "
      }
    }
    // \s+ → " " then trim (JS regex \s includes tabs/newlines).
    return out.split(whereSeparator: \.isWhitespace).joined(separator: " ")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// archiveSearchParams: exact URL (fl[]/sort[] pre-encoded exactly like JS).
  public static func searchParams(_ query: String, page: Int = 1, scopeIdx: Int = 0) -> (url: String, rows: Int)? {
    let q = sanitizeQuery(query)
    if q.isEmpty { return nil }
    let tpl = scopes[min(scopeIdx, scopes.count - 1)]
    let rows = 24
    let start = (max(1, page) - 1) * rows
    let url = "https://archive.org/advancedsearch.php"
      + "?q=" + jsURIComponent(tpl.replacingOccurrences(of: "{q}", with: q))
      + "&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator&fl%5B%5D=year"
      + "&rows=\(rows)&start=\(start)&sort%5B%5D=identifier&output=json"
    return (url, rows)
  }

  /// parseArchiveSearch: Solr docs → seeds. Title keeps the part before " / "
  /// (strip " / read by X" tails); various/unknown creators become null.
  public static func parseSearch(_ json: JSONDict) -> [ArchiveSeed] {
    let docs = (asDict(json["response"])?["docs"]).flatMap(asArray) ?? []
    return docs.compactMap { raw in
      guard let d = asDict(raw), let identifier = asStr(d["identifier"]) else { return nil }
      // JS: String(d.title || "") — any falsy becomes "".
      let title = jsonStringOf(d["title"] ?? "").components(separatedBy: " / ").first?
        .trimmingCharacters(in: .whitespaces) ?? ""
      var creator: String? = nil
      if let c = d["creator"], !(c is NSNull) {
        let cs = jsonStringOf(c)
        if !cs.isEmpty && variousCreator.first(cs) == nil { creator = cs }
      }
      var year: String? = nil
      if let y = d["year"], !(y is NSNull) {
        let ys = jsonStringOf(y)
        year = ys.isEmpty ? nil : ys
      }
      return ArchiveSeed(identifier: identifier, title: title, creator: creator, year: year)
    }
  }

  /// JS String() coercion for the scalar fields we touch.
  private static func jsonStringOf(_ v: Any?) -> String {
    guard let v, !(v is NSNull) else { return "" }
    if let s = v as? String { return s }
    if let n = v as? NSNumber {
      if n === kCFBooleanTrue || n === kCFBooleanFalse { return n.boolValue ? "true" : "false" }
      return n.doubleValue == n.doubleValue.rounded() && abs(n.doubleValue) < 1e15
        ? String(n.int64Value) : String(n.doubleValue)
    }
    return String(describing: v)
  }

  /// titleOverlap: relevance guard for the broad scope — kept verbatim,
  /// including the second includes() without its trailing space.
  public static func titleOverlap(_ query: String, _ title: String) -> Bool {
    let qs = sanitizeQuery(query).lowercased().split(separator: " ").map(String.init)
    let ts = " " + sanitizeQuery(title).lowercased() + " "
    if qs.isEmpty { return true }
    var hits = 0
    for w in qs {
      if ts.contains(" \(w) ") || ts.contains(" \(w)") { hits += 1 }
    }
    return hits >= max(1, Int(ceil(Double(qs.count) / 2.0)))
  }

  /// archiveDownloadUrl: identifier + each name component encodeURIComponent'd.
  public static func downloadUrl(_ identifier: String, _ fileName: String) -> String {
    let path = fileName.split(separator: "/", omittingEmptySubsequences: false)
      .map { jsURIComponent(String($0)) }
      .joined(separator: "/")
    return "https://archive.org/download/\(identifier)/\(path)"
  }

  /// expandArchiveItem: fetch https://archive.org/metadata/<id>, keep the
  /// audio files (a single-file M4B wins over loose chapters), natural-sort,
  /// build direct stream URLs. nil when the item holds no playable audio.
  public static func expand(_ seed: ArchiveSeed) async -> ArchiveItem? {
    // TTLCache<JSONDict?>: get() is (JSONDict?)?? — outer = present in cache,
    // inner = stored value (nil = negative hit).
    switch metaCache.get(seed.identifier) {
    case let .some(.some(value)) where value != nil:
      let meta = value!
      guard let files = asArray(meta["files"]), !files.isEmpty else { return nil }
      return rebuildItem(seed, meta)
    case .some(.some):
      return nil // negative cache hit — JS caches null after a failed fetch too
    default:
      break // miss, fetch below
    }
    var json: JSONDict? = nil
    do {
      // withRetrySafe: retries 1, baseDelayMs 400 (archiveorg.js).
      json = try await withRetry(1, 400) {
        try await fetchJSON("https://archive.org/metadata/\(jsURIComponent(seed.identifier))")
      }
    } catch { json = nil }
    metaCache.set(seed.identifier, json)
    guard let json, let files = asArray(json["files"]), !files.isEmpty else { return nil }
    return rebuildItem(seed, json)
  }

  /// rebuildItem in archiveorg.js.
  static func rebuildItem(_ seed: ArchiveSeed, _ meta: JSONDict) -> ArchiveItem? {
    let entries = (meta["files"]).flatMap(asArray)?.compactMap(asDict) ?? []
    let all = entries.filter { f in
      guard let name = asStr(f["name"]) else { return false }
      return audExt.first(name) != nil && junkName.first(name) == nil
    }
    if all.isEmpty { return nil }
    // A single M4B means one book file with embedded chapters — always prefer it.
    let singles = all.filter { singleFileExt.first(asStr($0["name"]) ?? "") != nil }
    let take = singles.isEmpty ? all : singles
    let sorted = take.sorted { naturalNameCompare(asStr($0["name"]) ?? "", asStr($1["name"]) ?? "") }
    let files = sorted.map { f -> ArchiveFile in
      let name = asStr(f["name"]) ?? ""
      return ArchiveFile(name: name, url: downloadUrl(seed.identifier, name), size: Int64(asNum(f["size"]) ?? 0))
    }
    if files.isEmpty { return nil }
    let firstExt = extTail.first(files[0].name).flatMap { RX.g($0, files[0].name, 1) } ?? "mp3"
    let title = seed.title.isEmpty ? seed.identifier : seed.title
    let name = seed.creator.map { "\(title) - \($0)" } ?? title
    return ArchiveItem(name: name, archiveId: seed.identifier,
                       size: files.reduce(0) { $0 + $1.size },
                       format: firstExt.uppercased(), files: files)
  }

  /// searchArchiveOrg: precise scope first, fall back to the broad one while
  /// fewer than 8 seeds; then expand every seed in parallel (pLimit 5).
  /// Archive rows are always ⚡instant (direct HTTPS).
  public static func search(query: String, page: Int = 1) async throws -> [ArchiveItem] {
    var seen = Set<String>()
    var seeds: [ArchiveSeed] = []
    var scope = 0
    while scope < scopes.count && seeds.count < 8 {
      guard let p = searchParams(query, page: page, scopeIdx: scope) else { return [] }
      var json: JSONDict?
      switch searchCache.get(p.url) {
      case let .some(.some(v)):
        json = v ?? nil // negative hit → nil, same as a failed fetch
      default:
        var fetched: JSONDict? = nil
        do { fetched = try await fetchJSON(p.url) } catch { fetched = nil }
        searchCache.set(p.url, fetched)
        json = fetched
      }
      guard let json else {
        if scope == 0 { throw APIError.http(0, "Archive.org is unreachable from this network.") }
        scope += 1
        continue
      }
      for d in parseSearch(json) {
        if titleOverlap(query, d.title) && !seen.contains(d.identifier) {
          seen.insert(d.identifier)
          seeds.append(d)
        }
      }
      if seeds.isEmpty && scope == 0 { scope += 1; continue } // precise empty → try broad
      break
    }
    if seeds.isEmpty { return [] }
    // Promise.allSettled in JS: a failed expansion just drops that row.
    let ops: [() async throws -> ArchiveItem?] = seeds.map { seed in { await expand(seed) } }
    let settled = await pLimit(5, ops)
    return settled.compactMap { $0 ?? nil }
  }
}
