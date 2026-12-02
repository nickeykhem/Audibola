// Backup.swift — ports src/backup.js (v2 doc) + the merge core of
// src/library.js (mergeBackupBooks). Field names and object key ORDER match
// the RN app exactly so phone↔Mac docs are interchangeable.
//
// An ordered JSON writer is used (not JSONSerialization) so the emitted doc
// keeps the JS key order: format,version,exportedAt,books,listening,
// listeningBooks,settings,downloads — and books carry id,title,author,
// poster,format,saved,savedAt,rating,progress,bookmarks in pick order.
import Foundation

public indirect enum JValue {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JValue])
  case object([(String, JValue)])

  /// Convert any JSONSerialization result. NOTE: Swift bridges NSNumber↔Bool,
  /// so booleans must be detected via the CF type id BEFORE reading a number.
  public init(any: Any?) {
    if any == nil || any is NSNull { self = .null; return }
    if let n = any as? NSNumber {
      if CFGetTypeID(n) == CFBooleanGetTypeID() { self = .bool(n.boolValue) }
      else { self = .number(n.doubleValue) }
      return
    }
    if let s = any as? String { self = .string(s); return }
    if let arr = any as? [Any] { self = .array(arr.map { JValue(any: $0) }); return }
    if let dict = any as? [String: Any] {
      // No insertion order survives JSONSerialization dictionaries; keep a
      // stable (sorted) order — semantically irrelevant for merge.
      self = .object(dict.sorted { $0.key < $1.key }.map { ($0.key, JValue(any: $0)) })
      return
    }
    self = .null
  }

  public var anyValue: Any {
    switch self {
    case .null: return NSNull()
    case .bool(let b): return b
    case .number(let n): return n
    case .string(let s): return s
    case .array(let a): return a.map { $0.anyValue }
    case .object(let pairs):
      // JSONDictionary needs [String: Any]; duplicates can't happen in our docs.
      var d = [String: Any]()
      for (k, v) in pairs { d[k] = v.anyValue }
      return d
    }
  }

  /// JSON.stringify equivalent (same string escaping as ItemId.jsonString).
  public func serialized() -> String {
    switch self {
    case .null: return "null"
    case .bool(let b): return b ? "true" : "false"
    case .number(let n):
      if n == n.rounded() && abs(n) < 1e15 { return String(Int64(n)) }
      return String(n)
    case .string(let s): return "\"" + ItemId.jsonString(s) + "\""
    case .array(let a): return "[" + a.map { $0.serialized() }.joined(separator: ",") + "]"
    case .object(let pairs):
      return "{" + pairs.map { "\"\(ItemId.jsonString($0.0))\":\($0.1.serialized())" }.joined(separator: ",") + "}"
    }
  }
}

public enum Backup {
  public static let backupFormat = "bustaudio-backup"
  public static let backupVersion = 2
  /// PROGRESS_FIELDS in backup.js — same order.
  static let progressFields = ["position", "trackIndex", "duration", "finished", "lastPlayed", "rate", "trackDurations"]
  /// The pick() list from backup.js books map.
  static let bookFields = ["id", "title", "author", "poster", "format", "saved", "savedAt", "rating"]

  static func truthy(_ v: JValue?) -> Bool {
    switch v {
    case nil, .null: return false
    case .bool(let b): return b
    case .number(let n): return n != 0
    case .string(let s): return !s.isEmpty
    default: return true
    }
  }

  /// buildBackup in backup.js. `settings` = the DEFAULTS keys this device
  /// defines (Mac defines speed + instantOnly; see Settings.swift) — the
  /// TorBox key NEVER travels (backup.js never contained it).
  public static func build(lib: [String: JSONDict], settings: [(String, JValue)], now: Int64) -> String {
    var bookList: [JValue] = []
    for b in lib.values {
      guard let id = asStr(b["id"]), !id.isEmpty, asStr(b["type"]) != "comic" else { continue }
      var pairs: [(String, JValue)] = []
      for k in bookFields {
        if let v = b[k], !(v is NSNull) { pairs.append((k, JValue(any: v))) }
      }
      if let p = asDict(b["progress"]) {
        var pp: [(String, JValue)] = []
        for k in progressFields where p[k] != nil { pp.append((k, JValue(any: p[k]))) }
        pairs.append(("progress", .object(pp)))
      }
      if let marks = asArray(b["bookmarks"]), !marks.isEmpty { pairs.append(("bookmarks", JValue(any: marks))) }
      bookList.append(.object(pairs))
    }
    // v2: ids THIS device keeps as offline files — the Mac downloads nothing,
    // so this is always [] (but the field ships, per backup.js).
    let downloads = lib.values.compactMap { b -> JValue? in
      guard let id = asStr(b["id"]), !id.isEmpty, truthy(JValue(any: b["downloaded"])), asStr(b["type"]) != "comic" else { return nil }
      return .string(id)
    }
    let doc: JValue = .object([
      ("format", .string(backupFormat)),
      ("version", .number(Double(backupVersion))),
      ("exportedAt", .number(Double(now))),
      ("books", .array(bookList)),
      // Mac tracks no listening stats (stats.js is phone-only): empty objects.
      ("listening", .object([])),
      ("listeningBooks", .object([])),
      ("settings", .object(settings)),
      ("downloads", .array(downloads)),
    ])
    return doc.serialized()
  }

  /// mergeBackupBooks in library.js — the whole merge core, ported verbatim:
  /// newest lastPlayed wins per book, bookmarks unioned by createdAt,
  /// saved/rating only ever gained.
  public static func mergeBooks(into lib: inout [String: JSONDict], books: [JSONDict]) -> (added: Int, updated: Int) {
    var added = 0
    var updated = 0
    for b in books {
      guard let id = asStr(b["id"]), !id.isEmpty else { continue }
      let existing = lib[id]
      if existing == nil {
        var entry: JSONDict = ["id": id, "title": b["title"] ?? "", "files": [Any]() ]
        if truthy(JValue(any: b["author"])) { entry["author"] = b["author"] }
        if truthy(JValue(any: b["poster"])) { entry["poster"] = b["poster"] }
        if truthy(JValue(any: b["format"])) { entry["format"] = b["format"] }
        if let p = asDict(b["progress"]) { entry["progress"] = p }
        if let m = asArray(b["bookmarks"]) { entry["bookmarks"] = m }
        if truthy(JValue(any: b["saved"])) { entry["saved"] = true; entry["savedAt"] = asNum(b["savedAt"]).map { $0 } ?? 0 }
        if truthy(JValue(any: b["rating"])) { entry["rating"] = b["rating"] }
        lib[id] = entry
        added += 1
        continue
      }
      var ex = existing!
      let mine = asDict(ex["progress"]) ?? [:]
      let theirs = asDict(b["progress"])
      let newer = theirs != nil && (asNum(theirs?["lastPlayed"]) ?? 0) > (asNum(mine["lastPlayed"]) ?? 0)
      // Bookmarks union keyed by createdAt (JS Map keeps insertion order).
      var marks: [(Int64, JSONDict)] = []
      var seen = Set<Int64>()
      for m in (asArray(ex["bookmarks"]) ?? []).compactMap(asDict) {
        let c = asInt(m["createdAt"]) ?? 0
        if seen.insert(c).inserted { marks.append((c, m)) }
      }
      var gained = false
      for m in (asArray(b["bookmarks"]) ?? []).compactMap(asDict) {
        let c = asInt(m["createdAt"]) ?? 0
        if !seen.contains(c) { seen.insert(c); marks.append((c, m)); gained = true }
      }
      let gainedSaved = truthy(JValue(any: b["saved"])) && !truthy(JValue(any: ex["saved"]))
      let gainedRating = truthy(JValue(any: b["rating"])) && !truthy(JValue(any: ex["rating"]))
      if !newer && !gained && !gainedSaved && !gainedRating { continue }
      if gainedSaved { ex["saved"] = true; ex["savedAt"] = asNum(b["savedAt"]).map { $0 } ?? 0 }
      if gainedRating { ex["rating"] = b["rating"] }
      if newer, let theirs {
        var merged = mine
        for (k, v) in theirs { merged[k] = v }
        ex["progress"] = merged
      }
      ex["bookmarks"] = marks
        .sorted { a, x in
          let ta = asNum(a.1["trackIndex"]) ?? 0, tb = asNum(x.1["trackIndex"]) ?? 0
          if ta != tb { return ta < tb }
          return (asNum(a.1["position"]) ?? 0) < (asNum(x.1["position"]) ?? 0)
        }
        .map { $0.1 as Any }
      lib[id] = ex
      updated += 1
    }
    return (added, updated)
  }

  /// restoreBackup in backup.js (validation part). applySettings=false for
  /// cloud sync — books/progress merge, preferences never travel.
  @MainActor
  public static func restore(doc: JSONDict, into lib: inout [String: JSONDict], applySettings: Bool) throws -> (added: Int, updated: Int) {
    guard asStr(doc["format"]) == backupFormat, asArray(doc["books"]) != nil else {
      throw APIError.http(0, "That isn't an Audibola backup — paste the whole text you saved.")
    }
    if (asNum(doc["version"]) ?? 0) > Double(backupVersion) {
      throw APIError.http(0, "This backup comes from a newer app version. Update the app first.")
    }
    // filter: b && typeof b.id === "string" && b.id && typeof b.title === "string"
    let books = (asArray(doc["books"]) ?? []).compactMap(asDict).filter { b in
      asStr(b["id"]) != nil && !(asStr(b["id"])!.isEmpty) && asStr(b["title"]) != nil
    }
    let result = mergeBooks(into: &lib, books: books)
    if applySettings, let s = asDict(doc["settings"]) {
      // Only the keys the Mac knows, and only with the right type (the JS
      // checks `typeof value === typeof DEFAULTS[key]`).
      if let speed = asNum(s["speed"]) { Settings.shared.speed = speed }
      if let instant = s["instantOnly"] as? Bool { Settings.shared.instantOnly = instant }
    }
    // data.listening merge (stats.js) is skipped: the Mac tracks no stats.
    return result
  }
}
