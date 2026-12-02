// Util.swift — small shared helpers. Ports bits of src/solo/transport.js
// (fetch), src/solo/cache.js (TTLCache, withRetry, pLimit) and JS String/URI
// behaviour the ports depend on.
import Foundation

/// JS `encodeURIComponent`: unreserved = A-Za-z0-9 and - _ . ! ~ * ' ( )
/// Everything else → %XX over UTF-8 bytes. (encodeURIComponent does NOT
/// escape ! ~ * ' ( ) the way Swift's urlAllowed sets assume.)
func jsURIComponent(_ s: String) -> String {
  var out = ""
  for byte in Array(s.utf8) {
    let c = Character(UnicodeScalar(byte))
    if c.isASCII, "-_.!~*'()".contains(c) { out.append(c) }
    else if byte >= 0x30 && byte <= 0x39 || byte >= 0x41 && byte <= 0x5A || byte >= 0x61 && byte <= 0x7A { out.append(c) }
    else { out += String(format: "%%%02X", byte) }
  }
  return out
}

/// JS `Date.now()` in milliseconds.
func jsNow() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

/// src/solo/cache.js TTLCache (minimal: get returns nil on miss/expiry;
/// `undefined` vs null distinction in JS is about cached-miss entries — here
/// a stored `T?` with nil means "cached negative", absent key means miss).
public final class TTLCache<Value> {
  private let ttlMs: Int64
  private let maxEntries: Int
  private var store: [String: (value: Value, at: Int64)] = [:]
  private let lock = NSLock()

  public init(ttlMs: Int64, maxEntries: Int = 500) {
    self.ttlMs = ttlMs
    self.maxEntries = maxEntries
  }

  /// nil = not cached. Pass `value: nil` to cache a negative result.
  public func get(_ key: String) -> Value?? {
    lock.lock(); defer { lock.unlock() }
    guard let hit = store[key] else { return nil }
    if jsNow() - hit.at > ttlMs { store.removeValue(forKey: key); return nil }
    return hit.value
  }

  public func set(_ key: String, _ value: Value) {
    lock.lock(); defer { lock.unlock() }
    if store.count >= maxEntries { store.removeAll(keepingCapacity: true) }
    store[key] = (value, jsNow())
  }
}

/// src/solo/cache.js withRetry (retries = extra attempts after the first).
func withRetry<T>(_ retries: Int = 1, _ baseDelayMs: Int = 400, _ op: () async throws -> T) async throws -> T {
  var attempt = 0
  while true {
    do { return try await op() }
    catch {
      attempt += 1
      if attempt > retries { throw error }
      try? await Task.sleep(nanoseconds: UInt64(baseDelayMs * 1_000_000))
    }
  }
}

/// Tiny concurrency limiter (src/solo/cache.js pLimit): run at most `limit`
/// of the given async operations at a time, preserving order of results.
func pLimit<T: Sendable>(_ limit: Int, _ ops: [() async throws -> T]) async -> [T?] {
  await withTaskGroup(of: (Int, T?).self) { group in
    var results = [T?](repeating: nil, count: ops.count)
    var next = 0
    var inflight = 0
    func spawn() {
      let i = next
      next += 1
      inflight += 1
      let op = ops[i]
      group.addTask {
        do { return (i, try await op()) } catch { return (i, nil) } // pLimit here: failures become nil (allSettled semantics)
      }
    }
    while next < ops.count && inflight < limit { spawn() }
    for await (i, v) in group {
      results[i] = v
      inflight -= 1
      if next < ops.count { spawn() }
    }
    return results
  }
}

/// NSRegularExpression convenience used by the Goodreads/JS-regex ports.
struct RX {
  let re: NSRegularExpression
  init(_ pattern: String, _ opts: NSRegularExpression.Options = []) throws {
    re = try NSRegularExpression(pattern: pattern, options: opts)
  }
  var matchesAll: NSRegularExpression.Options { [.caseInsensitive] }

  func first(_ s: String) -> NSTextCheckingResult? {
    re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s))
  }
  func all(_ s: String) -> [NSTextCheckingResult] {
    re.matches(in: s, range: NSRange(s.startIndex..., in: s))
  }
  func split(_ s: String) -> [String] {
    var parts: [String] = []
    var last = s.startIndex
    for m in all(s) {
      guard let r = Range(m.range, in: s) else { continue }
      parts.append(String(s[last..<r.lowerBound]))
      last = r.upperBound
    }
    parts.append(String(s[last...]))
    return parts
  }
  static func g(_ m: NSTextCheckingResult, _ s: String, _ i: Int) -> String? {
    guard let r = Range(m.range(at: i), in: s) else { return nil }
    return String(s[r])
  }
  /// Replace every match with `f(match)`.
  func replace(_ s: String, _ f: (String, NSTextCheckingResult) -> String) -> String {
    var out = ""
    var last = s.startIndex
    for m in all(s) {
      guard let r = Range(m.range, in: s), let full = Range(m.range(at: 0), in: s) else { continue }
      out += s[last..<r.lowerBound]
      out += f(String(s[full]), m)
      last = r.upperBound
    }
    out += s[last...]
    return out
  }
}

/// Loose JSON dictionary helpers (library/backup docs are heterogeneous JSON).
public typealias JSONDict = [String: Any]
func asDict(_ v: Any?) -> JSONDict? { v as? JSONDict }
func asArray(_ v: Any?) -> [Any]? { v as? [Any] }
func asStr(_ v: Any?) -> String? { v as? String }
func asNum(_ v: Any?) -> Double? { (v as? NSNumber)?.doubleValue }
func asInt(_ v: Any?) -> Int64? { (v as? NSNumber)?.int64Value }

/// JS `String(a).localeCompare(String(b), "en", { numeric: true,
/// sensitivity: "base" })` — naturalName in archiveorg.js. localizedStandard-
/// Compare is the macOS equivalent (numeric-aware, case/diacritic-insensitive).
func naturalNameCompare(_ a: String, _ b: String) -> Bool {
  a.localizedStandardCompare(b) == .orderedAscending
}

enum APIError: LocalizedError {
  case http(Int, String)
  case notJSON
  var errorDescription: String? {
    switch self {
    case .http(let code, let what): return what.isEmpty ? "HTTP \(code)" : what
    case .notJSON: return "The server answered something that isn't JSON."
    }
  }
}

/// Shared URLSession with a stable, honest User-Agent (RN's fetch sends its
/// own; archive.org/Goodreads accept any UA).
let httpClient: URLSession = {
  let cfg = URLSessionConfiguration.default
  cfg.timeoutIntervalForRequest = 12
  cfg.httpAdditionalHeaders = ["User-Agent": "Audibola/4.8.4 (macOS)"]
  return URLSession(configuration: cfg)
}()
