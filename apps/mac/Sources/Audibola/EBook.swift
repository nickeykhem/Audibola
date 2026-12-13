// EBook.swift — Read along while the audio keeps playing ("I fall asleep
// listening"): toggle the current audiobook into an ebook page view that
// (a) opens at the page the audio is on and (b) seeks the audio whenever the
// user turns a page. Sync is PROPORTIONAL (same % through the work), which
// is as exact as two different media of one book can be without EPUB media
// overlays. No ebook yet? "Find eBook" searches Project Gutenberg, the
// Internet Archive and The Pirate Bay (via apibay, cat 102 — the phone's
// ebook category); Pirate Bay files come through TorBox like audio does.
import AppKit
import CryptoKit
import Foundation
import Observation
import PDFKit
import SwiftUI

// MARK: - Search

struct EbookHit: Identifiable, Hashable {
  let key: String          // gutenberg id / IA identifier / PB info_hash
  let title: String
  let subtitle: String
  let source: String       // display source name
  let downloadURL: String? // direct https download (Gutenberg / IA)
  let magnet: String?      // Pirate Bay
  let sizeText: String?
  var id: String { source + "|" + key }
}

enum EbookSearch {
  /// Library titles arrive as "Kill Me If You Can Book 1 - Cody Bray" (ABB
  /// format); every source wants just the book title. Never empties a title.
  static func sanitizeQuery(_ raw: String) -> String {
    // Cut the author suffix first ("Title - Author - Series" → "Title").
    var s = raw.components(separatedBy: " - ").first ?? raw

    // Drop bracketed segments "(1965)", "[1984]".
    for (open, close) in [("(", ")"), ("[", "]")] {
      while let o = s.range(of: open) {
        guard let c = s.range(of: close, range: o.upperBound..<s.endIndex) else { break }
        s.replaceSubrange(o.lowerBound..<c.upperBound, with: " ")
      }
    }
    // Token pass: drop book/part markers and library qualifiers.
    let markers: Set<String> = ["book", "part", "vol", "volume", "cd"]
    let qualifiers: Set<String> = ["novel", "novella", "memoir", "autobiography", "biography", "audiobook"]
    var tokens = s.split(whereSeparator: { $0 == "\n" || $0 == " " || $0 == "\t" || $0 == "\u{201C}" || $0 == "\u{201D}" || $0 == "\"" || $0 == "'" || $0 == "’" })
      .map(String.init)
    var kept: [String] = []
    var lastWasMarker = false
    for (i, tok) in tokens.enumerated() {
      let lower = tok.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".,:;!?"))
      if lower.isEmpty { continue }
      if markers.contains(lower) { lastWasMarker = true; continue }
      let isNumber = !tok.isEmpty && tok.allSatisfy { $0.isNumber || "ivxIVX".contains($0) }
      if isNumber && lastWasMarker { lastWasMarker = false; continue } // "Book 1" → both go
      lastWasMarker = false
      if qualifiers.contains(lower) && (i == tokens.count - 1 || i == tokens.count - 2) { continue }
      kept.append(tok)
    }
    // Trailing four-digit year (keep "1984" when it IS the title).
    if kept.count > 1, let last = kept.last, last.count == 4, last.allSatisfy({ $0.isNumber }),
       (1500...2099).contains(Int(last) ?? 0) {
      kept.removeLast()
    }
    // Leading article only for longer titles ("The Road" → "Road" is fine;
    // "1984" and "It" stay whole).
    if kept.count >= 2, let first = kept.first, ["a", "the", "an"].contains(first.lowercased()) {
      kept.removeFirst()
    }
    let joined = kept.joined(separator: " ").replacingOccurrences(of: "  ", with: " ").trimmingCharacters(in: .whitespaces)
    return joined.isEmpty ? raw.trimmingCharacters(in: .whitespaces) : joined
  }

  /// Sources we can't fetch in-app (login/JS walls): open the browser, the
  /// user's Z-Library session lives there; downloads come back via Import.
  static func browserLinks(_ query: String) -> [(name: String, url: String)] {
    let q = sanitizeQuery(query)
    guard !q.isEmpty else { return [] }
    let e = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? q
    return [
      (name: "Z-Library", url: "https://z-library.sk/search/\(e)"),
      (name: "Anna's Archive", url: "https://annas-archive.org/search?q=\(e)"),
    ]
  }

  /// Internet Archive variants, best first: exact phrase, then loose words.
  /// (The ~ fuzzy operator is NOT valid here — it errors with
  /// "a reserved character appears at an unexpected position".)
  static func iaQueryVariants(_ title: String) -> [String] {
    let t = title.trimmingCharacters(in: .whitespaces)
    guard !t.isEmpty else { return [] }
    return ["title:(\"\(t)\") AND mediatype:(texts)", "title:(\(t)) AND mediatype:(texts)"]
  }

  /// All sources in parallel; grouped in the UI in this priority order.
  static func search(_ query: String) async -> [(source: String, hits: [EbookHit])] {
    let q = sanitizeQuery(query)
    guard !q.isEmpty else {
      return [("Project Gutenberg", []), ("Internet Archive", []), ("Open Library", []), ("The Pirate Bay", [])]
    }
    async let g = gutenberg(q)
    async let p = pirateBay(q)
    let ia = (try? await internetArchive(q)) ?? []
    let ol = await openLibrary(q, skipIdentifiers: Set(ia.map(\.key)))
    return [("Project Gutenberg", (try? await g) ?? []),
            ("Internet Archive", ia),
            ("Open Library", ol),
            ("The Pirate Bay", (try? await p) ?? [])]
  }

  private static func enc(_ s: String) -> String {
    s.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? s
  }

  /// Gutendex JSON API — public-domain books with direct epub links.
  static func gutenberg(_ query: String) async throws -> [EbookHit] {
    let url = "https://gutendex.com/books?search=\(enc(query))"
    let top = try await withThrowingTaskGroup(of: JSONDict.self) { g in
      g.addTask { try await fetchJSON(url) }
      g.addTask { try await fetchJSON("https://gutendex.com/books?search=\(enc(query))") } // retry once
      defer { g.cancelAll() }
      return try await g.next() ?? [:]
    }
    let rows = (top["results"]).flatMap(asArray) ?? []
    var out: [EbookHit] = []
    for case let r as JSONDict in rows.prefix(8) {
      guard let title = asStr(r["title"]),
            let epub = (asDict(r["formats"])?["application/epub+zip"]) as? String else { continue }
      let author = asStr(r["author"]) ?? ""
      let cover = (asDict(r["covers"])?["100x"]) as? String
      _ = cover // (grid shows no covers in the find-list; keep rows light)
      out.append(EbookHit(key: asStr(r["id"]) ?? epub, title: title,
                          subtitle: author.isEmpty ? "Project Gutenberg" : author,
                          source: "Project Gutenberg",
                          downloadURL: epub, magnet: nil, sizeText: nil))
    }
    return out
  }

  /// Internet Archive texts with a real downloadable .epub/.txt file
  /// (lending-only items lack a file and drop out). Exact-phrase search
  /// first; loose words as fallback when the phrase finds nothing.
  static func internetArchive(_ query: String) async throws -> [EbookHit] {
    var candidates: [(id: String, title: String)] = []
    for variant in iaQueryVariants(query) {
      let url = "https://archive.org/advancedsearch.php?q=\(enc(variant))"
        + "&fl%5B%5D=identifier&fl%5B%5D=title&rows=10&page=1&output=json"
      let json = try? await fetchJSON(url)
      let docs = ((asDict(json?["response"])?["docs"]).flatMap(asArray)) ?? []
      for case let d as JSONDict in docs {
        if let identifier = asStr(d["identifier"]) {
          candidates.append((identifier, asStr(d["title"]) ?? identifier))
        }
      }
      if !candidates.isEmpty { break }
    }
    return await resolveArchiveFiles(candidates, source: "Internet Archive")
  }

  /// Open Library: author-aware matching; the actual files live on
  /// archive.org, so rows resolve through the same metadata step. Only
  /// books with an archive.org id and a real ebook can be shown.
  static func openLibrary(_ query: String, skipIdentifiers: Set<String> = []) async -> [EbookHit] {
    let url = "https://openlibrary.org/search.json?q=\(enc(query))"
      + "&limit=8&fields=title,author_name,ebook_access,ia"
    guard let json = try? await fetchJSON(url),
          let docs = (json["docs"]).flatMap(asArray) else { return [] }
    var candidates: [(id: String, title: String)] = []
    for case let d as JSONDict in docs {
      // OL's `ia` is sometimes a single id, sometimes a list of them.
      let iaRaw = d["ia"]
      guard let ia = asStr(iaRaw) ?? (asArray(iaRaw)?.first).flatMap({ asStr($0) }),
            !skipIdentifiers.contains(ia) else { continue }
      let access = asStr(d["ebook_access"]) ?? ""
      if access == "no_ebook" || access == "unavailable" { continue }
      candidates.append((ia, asStr(d["title"]) ?? ia))
      if candidates.count >= 6 { break }
    }
    return await resolveArchiveFiles(candidates, source: "Open Library")
  }

  /// Resolve archive.org identifiers against the metadata file lists
  /// (parallel); keep items that really have an epub/txt to download.
  static func resolveArchiveFiles(_ candidates: [(id: String, title: String)], source: String) async -> [EbookHit] {
    var resolved: [Int: EbookHit] = [:]
    await withTaskGroup(of: (Int, EbookHit?).self) { group in
      for (i, c) in candidates.enumerated() {
        group.addTask {
          guard let meta = try? await fetchJSON("https://archive.org/metadata/\(c.id)"),
                let files = (meta["files"]).flatMap(asArray) else { return (i, nil) }
          var epub: String?
          var txt: String?
          var epubSize: Double?
          for case let f as JSONDict in files {
            guard let n = asStr(f["name"]) else { continue }
            let ext = (n as NSString).pathExtension.lowercased()
            if ext == "epub" && epub == nil { epub = n; epubSize = asNum(f["size"]) }
            if ext == "txt" && txt == nil { txt = n }
          }
          let chosen = epub ?? txt
          guard let chosen else { return (i, nil) }
          let dl = "https://archive.org/download/\(c.id)/" +
            (chosen.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? chosen)
          let sizeText = (epubSize ?? 0) > 0 ? TorBox.formatBytes(epubSize!) : nil
          let subtitle = source == "Internet Archive" ? "archive.org/\(c.id)" : "via archive.org/\(c.id)"
          return (i, EbookHit(key: c.id, title: c.title, subtitle: subtitle,
                              source: source, downloadURL: dl, magnet: nil, sizeText: sizeText))
        }
      }
      for await (i, hit) in group { if let hit { resolved[i] = hit } }
    }
    return resolved.keys.sorted().compactMap { resolved[$0] }
  }

  /// The Pirate Bay via apibay.org (same endpoint the phone uses, cat=102
  /// = Books > eBooks). Downloads run through TorBox.
  static func pirateBay(_ query: String) async throws -> [EbookHit] {
    let url = "https://apibay.org/q.php?q=\(enc(query))&cat=102"
    let data = try await withThrowingTaskGroup(of: Data.self) { g in
      g.addTask {
        var req = URLRequest(url: URL(string: url)!)
        req.timeoutInterval = 15
        let (data, _) = try await httpClient.data(for: req)
        return data
      }
      g.addTask { try await httpClient.data(from: URL(string: url)!).0 }
      defer { g.cancelAll() }
      return try await g.next() ?? Data()
    }
    let rows = (try? JSONSerialization.jsonObject(with: data) as? [JSONDict]) ?? []
    var out: [EbookHit] = []
    for r in rows.prefix(12) {
      guard let name = asStr(r["name"]), name != "None",
            let hash = asStr(r["info_hash"]), !hash.isEmpty,
            (asNum(r["seeds"]).map { $0 >= 1 } ?? true) else { continue }
      let dn = name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
      let magnet = "magnet:?xt=urn:btih:\(hash.lowercased())&dn=\(dn)"
      let size = asNum(r["size"])
      out.append(EbookHit(key: hash.lowercased(), title: name,
                          subtitle: "seeders \(Int(asNum(r["seeds"]) ?? 0))",
                          source: "The Pirate Bay",
                          downloadURL: nil, magnet: magnet,
                          sizeText: (size ?? 0) > 0 ? TorBox.formatBytes(size!) : nil))
    }
    return out
  }
}

// MARK: - Storage (per-book ebook files)

// MARK: smart sync (mirrors src/ebooks.js — anchors + chapter maps)

struct SyncAnchor: Codable, Equatable, Sendable {
  var pos: Double
  var page: Int
}

enum EbookSync {
  /// Sort by time, drop junk, keep only page-monotone entries.
  static func normalize(_ list: [SyncAnchor]) -> [SyncAnchor] {
    let clean = list
      .filter { $0.pos >= 0 && $0.page >= 0 }
      .sorted { $0.pos == $1.pos ? $0.page < $1.page : $0.pos < $1.pos }
    var mono: [SyncAnchor] = []
    for a in clean {
      if let last = mono.last {
        if a.page < last.page { continue }
        if a.page == last.page && a.pos == last.pos { continue }
      }
      mono.append(a)
    }
    return mono
  }

  /// Record a manual page turn; near-duplicates drop out, long lists thin.
  static func add(_ list: [SyncAnchor], pos: Double, page: Int, max count: Int = 12) -> [SyncAnchor] {
    let next = normalize(list + [SyncAnchor(pos: pos, page: page)])
    var dedup: [SyncAnchor] = []
    for a in next {
      if let last = dedup.last, abs(last.pos - a.pos) < 30, abs(Double(last.page - a.page)) <= 1 { continue }
      dedup.append(a)
    }
    guard dedup.count > count else { return dedup }
    let stride = (dedup.count + count - 1) / count
    return dedup.enumerated().compactMap { ($0.offset % stride == 0 || $0.offset == dedup.count - 1) ? $0.element : nil }
  }

  /// Learned points joined to the implied ends (0s→page 0, duration→last
  /// page) so the map is piecewise-linear and monotone across the WHOLE book
  /// — clamping outside the anchors instead was the "stuck on one page" bug.
  static func anchorPoints(_ anchors: [SyncAnchor], duration: Double, pageCount: Int) -> [SyncAnchor]? {
    let a = normalize(anchors).filter { duration <= 0 || $0.pos <= duration }
    guard a.count >= 2, duration > 0, pageCount >= 2 else { return nil }
    var pts: [SyncAnchor] = []
    if a[0].pos > 0 { pts.append(SyncAnchor(pos: 0, page: 0)) }
    pts.append(contentsOf: a)
    if pts[pts.count - 1].pos < duration { pts.append(SyncAnchor(pos: duration, page: pageCount - 1)) }
    return pts
  }

  /// Audio position → page (proportional until two anchors exist).
  static func pageFor(_ anchors: [SyncAnchor], position: Double, duration: Double, pageCount: Int) -> Int {
    guard let pts = anchorPoints(anchors, duration: duration, pageCount: pageCount) else {
      guard duration > 0 else { return 0 }
      let f = min(1, max(0, position / duration))
      return min(pageCount - 1, Int(f * Double(pageCount)))
    }
    func clamp(_ p: Double) -> Int { min(pageCount - 1, max(0, Int(p))) }
    if position <= pts[0].pos { return clamp(Double(pts[0].page)) }
    for i in 1..<pts.count where position <= pts[i].pos {
      let t = (position - pts[i - 1].pos) / max(1e-6, pts[i].pos - pts[i - 1].pos)
      return clamp(Double(pts[i - 1].page) + t * Double(pts[i].page - pts[i - 1].page))
    }
    return clamp(Double(pts[pts.count - 1].page))
  }

  /// Page → audio position (reverse direction, same anchors + implied ends).
  static func positionFor(_ anchors: [SyncAnchor], page: Int, pageCount: Int, duration: Double) -> Double {
    guard let pts = anchorPoints(anchors, duration: duration, pageCount: pageCount) else {
      return (Double(page) + 0.5) / Double(max(1, pageCount)) * duration
    }
    if page <= pts[0].page { return max(0, pts[0].pos) }
    for i in 1..<pts.count where page <= pts[i].page {
      let t = Double(page - pts[i - 1].page) / max(1e-6, Double(pts[i].page - pts[i - 1].page))
      return pts[i - 1].pos + t * (pts[i].pos - pts[i - 1].pos)
    }
    return min(duration, pts[pts.count - 1].pos)
  }

  static func load(from url: URL) -> [SyncAnchor] {
    guard let data = try? Data(contentsOf: url),
          let list = try? JSONDecoder().decode([SyncAnchor].self, from: data) else { return [] }
    return normalize(list)
  }

  static func save(_ anchors: [SyncAnchor], to url: URL) {
    guard let data = try? JSONEncoder().encode(anchors) else { return }
    try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? data.write(to: url, options: .atomic)
  }
}

struct EpubChapter: Equatable, Sendable {
  var title: String
  var offset: Int
}

struct ChapterPage: Equatable, Sendable {
  var title: String
  var page: Int
}

enum EbookChapters {
  private static func norm(_ s: String) -> String {
    String(s.uppercased().filter { $0 >= "A" && $0 <= "Z" || $0 >= "0" && $0 <= "9" })
  }

  /// "1. Chapter 1" (toc) vs "CHAPTER 1" (page heading): normalized lines,
  /// numbering-tolerant, digit-boundary aware, contents pages skipped
  /// (unless the chapter body actually starts on one).
  static func withPages(_ pages: [String], _ chapters: [EpubChapter]) -> [ChapterPage] {
    let allLines = pages.map { p in p.components(separatedBy: "\n").map(norm).filter { $0.count > 1 } }
    func isChapterList(_ l: String) -> Bool {
      let digits = l.prefix(while: { $0 >= "0" && $0 <= "9" }).count
      return digits > 0 && String(l.dropFirst(digits)).hasPrefix("CHAPTER")
    }
    func isContents(_ i: Int) -> Bool { allLines[i].filter(isChapterList).count >= 4 }
    let total = max(1, chapters.last?.offset ?? 1)
    return chapters.map { c in
      let t = String(norm(c.title).prefix(60))
      let bare = String(t.drop(while: { $0 >= "0" && $0 <= "9" }))
      let variants = [bare, t].filter { $0.count > 1 }
      func hit(_ line: String, _ v: String) -> Bool {
        if line == v { return true }
        guard line.hasPrefix(v), line.count > v.count else { return false }
        return !line[line.index(line.startIndex, offsetBy: v.count)].isNumber
      }
      var page = -1
      outer: for pass in 0..<2 {
        for i in 0..<pages.count {
          if pass == 0 && isContents(i) { continue }
          let use = (pass == 1 && bare != t) ? [bare] : variants
          if allLines[i].contains(where: { l in use.contains(where: { v in hit(l, v) }) }) { page = i; break outer }
        }
      }
      if page < 0 { page = min(pages.count - 1, Int(Double(c.offset) / Double(total) * Double(pages.count))) }
      return ChapterPage(title: c.title, page: page)
    }
  }

  /// The chapter a page sits in ("" when unknown).
  static func titleForPage(_ chapters: [ChapterPage], _ page: Int) -> String {
    var title = ""
    for c in chapters {
      if c.page <= page { title = c.title } else { break }
    }
    return title
  }
}

@MainActor
@Observable
final class EbookLibrary {
  static let shared = EbookLibrary()

  /// hit.key → progress 0…1 while fetching.
  var downloading: [String: Double] = [:]
  /// Book id whose ebook just finished downloading (views react & open it).
  var justDownloadedID: String?

  private var session: URLSession
  private init() { session = URLSession(configuration: .default) }

  static var ebooksRoot: URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    let dir = base.appendingPathComponent("Audibola/ebooks", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func dir(_ bookId: String) -> URL {
    let hex = SHA256.hash(data: Data(bookId.utf8)).map { String(format: "%02x", $0) }.joined()
    return Self.ebooksRoot.appendingPathComponent(String(hex.prefix(12)), isDirectory: true)
  }

  /// The reading file for a book (epub beats mobi beats pdf beats txt).
  func ebookFile(for bookId: String) -> URL? {
    let order = ["epub", "mobi", "azw3", "fb2", "lit", "pdb", "pdf", "txt"]
    let items = (try? FileManager.default.contentsOfDirectory(
      at: dir(bookId), includingPropertiesForKeys: nil)) ?? []
    for ext in order {
      if let f = items.first(where: { $0.pathExtension.lowercased() == ext }) { return f }
    }
    return nil
  }

  func hasEbook(_ bookId: String) -> Bool { ebookFile(for: bookId) != nil }

  /// Import a file the user downloaded in the browser (replaces the current
  /// ebook for this book). Returns the stored file name, nil if not an ebook.
  @discardableResult
  func importFile(_ url: URL, for bookId: String) -> String? {
    let ext = url.pathExtension.lowercased()
    guard ["epub", "txt", "pdf", "mobi", "azw3", "fb2"].contains(ext),
          FileManager.default.fileExists(atPath: url.path) else { return nil }
    delete(for: bookId)
    let dest = dir(bookId).appendingPathComponent(url.lastPathComponent)
    try? FileManager.default.createDirectory(at: dir(bookId), withIntermediateDirectories: true)
    do {
      if url.startAccessingSecurityScopedResource() {
        defer { url.stopAccessingSecurityScopedResource() }
        try FileManager.default.copyItem(at: url, to: dest)
      } else {
        try FileManager.default.copyItem(at: url, to: dest)
      }
      return url.lastPathComponent
    } catch {
      return nil
    }
  }

  /// sync.json sits next to the ebook file (learned audio⇄page anchors).
  func syncURL(for bookId: String) -> URL { dir(bookId).appendingPathComponent("sync.json") }

  func delete(for bookId: String) {
    try? FileManager.default.removeItem(at: dir(bookId))
  }

  /// Download an ebook hit into the book's folder. Direct URLs (Gutenberg,
  /// IA) stream straight; Pirate Bay magnets resolve through TorBox.
  func fetch(hit: EbookHit, for bookId: String) async {
    guard downloading[hit.key] == nil else { return }
    downloading[hit.key] = 0
    defer { downloading.removeValue(forKey: hit.key) }
    do {
      let file: StreamFile
      if let magnet = hit.magnet {
        let key = Settings.shared.torboxKey
        guard !key.isEmpty else { throw APIError.http(0, "Set your TorBox key first (⌘,).") }
        file = try await TorBox.ebookDownload(apiKey: key, magnet: magnet)
      } else if let s = hit.downloadURL, let url = URL(string: s) {
        file = StreamFile(title: url.lastPathComponent, url: s, filename: url.lastPathComponent, size: nil)
      } else {
        throw APIError.http(0, "That result has no downloadable file.")
      }
      let safeName = file.filename.replacingOccurrences(of: "/", with: "_")
      let dest = dir(bookId).appendingPathComponent(safeName)
      try? FileManager.default.createDirectory(at: dest.deletingLastPathComponent(),
                                               withIntermediateDirectories: true)
      try? FileManager.default.removeItem(at: dest)
      try await downloadFile(session: session, owner: "ebook:" + hit.key,
                             from: URL(string: file.url)!, to: dest) { [weak self] frac in
        Task { @MainActor in self?.downloading[hit.key] = frac }
      }
      justDownloadedID = bookId
    } catch {
      LibraryStore.shared.lastError = error.localizedDescription
    }
  }
}

// MARK: - Reader model (parsing + proportional page/position sync)

@MainActor
@Observable
final class ReaderModel {
  enum State { case empty, loading, ready, failed(String) }

  var bookId: String?
  var state: State = .empty
  var pages: [String] = []
  var chapters: [ChapterPage] = []
  var anchors: [SyncAnchor] = []
  var currentPage = 0
  var fontSize: Double = 17 {
    didSet { UserDefaults.standard.set(fontSize, forKey: "audibola.readerFont") }
  }
  private var manualHoldUntil = Date.distantPast  // don't fight the user's page turn

  init() {
    let saved = UserDefaults.standard.double(forKey: "audibola.readerFont")
    if saved > 0 { fontSize = saved }
  }

  var pageCount: Int { max(1, pages.count) }

  /// The chapter the current page sits in ("" when unknown).
  var chapterTitle: String { EbookChapters.titleForPage(chapters, currentPage) }

  func open(bookId: String) {
    self.bookId = bookId
    state = .loading
    let file = EbookLibrary.shared.ebookFile(for: bookId)
    anchors = EbookSync.load(from: EbookLibrary.shared.syncURL(for: bookId))
    Task { @MainActor in
      let result = await Task.detached(priority: .userInitiated) { () -> (String?, [EpubChapter], String?) in
        guard let file else { return (nil, [], "no-ebook") }
        return Self.loadText(file)
      }.value
      if let msg = result.2 {
        state = .failed(msg)
      } else if let text = result.0 {
        pages = Self.paginate(text)
        chapters = EbookChapters.withPages(pages, result.1)
        currentPage = audioPage()
        state = .ready
      } else {
        state = .failed("Could not read the ebook.")
      }
    }
  }

  // MARK: sync helpers (audio ⇄ page, learned anchors when we have them)

  /// The page the AUDIO is currently on.
  func audioPage() -> Int {
    let p = PlayerModel.shared
    guard p.duration > 0 else { return 0 }
    return EbookSync.pageFor(anchors, position: p.position, duration: p.duration, pageCount: pageCount)
  }
  /// Follow the voice: page turns itself while audio plays. Paused audio or a
  /// manual turn SUSPENDS following — the reader is for browsing whole pages
  /// too, not only read-along.
  func followAudio() {
    guard PlayerModel.shared.isPlaying else { return }
    if Date() < manualHoldUntil { return }
    let ap = audioPage()
    if ap != currentPage { currentPage = ap }
  }
  /// Pressing play means "read along" again — clear the browsing hold.
  func playStateChanged(playing: Bool) {
    guard playing else { return }
    manualHoldUntil = .distantPast
    followAudio()
  }
  /// "Jump to the audio position" — drop the hold and re-sync.
  func jumpToAudio() {
    manualHoldUntil = .distantPast
    let ap = audioPage()
    if ap != currentPage { currentPage = ap }
  }
  /// User turned a page. That is browsing FIRST; only while the audio of THIS
  /// book actually plays does it also mean "sync": record the anchor, move and
  /// seek the audio. Paused turns never hijack the audio position.
  func userTurned(to page: Int, store: LibraryStore, player: PlayerModel) {
    manualHoldUntil = .distantFuture
    currentPage = page
    guard let bookId, player.isPlaying, player.bookId == bookId, player.duration > 0 else { return }
    let pos = EbookSync.positionFor(anchors, page: page, pageCount: pageCount, duration: player.duration)
    anchors = EbookSync.add(anchors, pos: pos, page: page)
    EbookSync.save(anchors, to: EbookLibrary.shared.syncURL(for: bookId))
    player.seek(to: pos)
    store.checkpoint(id: bookId, position: pos, duration: player.duration, trackIndex: player.trackIndex, finished: false)
  }

  // MARK: file loading (off the main thread)

  nonisolated private static func loadText(_ url: URL) -> (String?, [EpubChapter], String?) {
    let ext = url.pathExtension.lowercased()
    do {
      switch ext {
      case "epub": let (t, ch) = try epubText(url); return (t, ch, nil)
      case "txt": return (try String(contentsOf: url, encoding: .utf8), [], nil)
      case "pdf": return (PDFDocument(url: url)?.string ?? "", [], nil)
      default:
        // FB2/MOBI/AZW3: no on-device layout here — show as raw text at best.
        if let s = try? String(contentsOf: url, encoding: .utf8), s.count > 200 { return (s, [], nil) }
        return (nil, [], "Audibola can render epub, pdf and txt on the Mac (this is .\(ext)).")
      }
    } catch {
      return (nil, [], "Could not read the ebook: \(error.localizedDescription)")
    }
  }

  /// EPUB → plain text following the spine. Unpacked with /usr/bin/ditto
  /// (system zip), OPF read with regex (epub OPFs are flat enough).
  nonisolated static func epubText(_ url: URL) throws -> (String, [EpubChapter]) {
    let fm = FileManager.default
    let tmp = fm.temporaryDirectory.appendingPathComponent("audibola-epub-\(UUID().uuidString)")
    defer { try? fm.removeItem(at: tmp) }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
    p.arguments = ["-x", "-k", url.path, tmp.path]
    try p.run()
    p.waitUntilExit()
    guard p.terminationStatus == 0 else { throw APIError.http(0, "Unzip failed") }

    // Find the OPF (container.xml points at it; fall back to any .opf).
    let all = (fm.enumerator(at: tmp, includingPropertiesForKeys: nil)?.compactMap { $0 as? URL }) ?? []
    guard let opfURL = all.first(where: { $0.lastPathComponent.lowercased() == "container.xml" })
      .flatMap({ (containerXML: URL) -> URL? in
        (try? String(contentsOf: containerXML, encoding: .utf8))
          .flatMap { xml in firstMatch(xml, #"<full-path>([^<]+)</full-path>"#) }
          .flatMap { rel in (tmp.appendingPathComponent(rel).hasDirectoryPath ? nil : tmp.appendingPathComponent(rel)) }
      }) ?? all.first(where: { $0.pathExtension.lowercased() == "opf" })
    else { throw APIError.http(0, "No OPF in epub") }

    let opfDir = opfURL.deletingLastPathComponent()
    let opf = (try? String(contentsOf: opfURL, encoding: .utf8)) ?? ""

    // toc.ncx (label per spine file) when present.
    var tocByHref: [String: String] = [:]
    if let ncxURL = all.first(where: { $0.pathExtension.lowercased() == "ncx" }),
       let ncxXML = try? String(contentsOf: ncxURL, encoding: .utf8) {
      for block in matches(ncxXML, #"<navPoint[\s\S]*?</navPoint>"#) {
        guard let label = firstMatch(block, #"<text>([\s\S]*?)</text>"#),
              let rawSrc = firstMatch(block, #"<content[^>]*\bsrc="([^"]+)"#) else { continue }
        let src = decodeEntities(rawSrc).components(separatedBy: "#").first ?? ""
        guard !src.isEmpty else { continue }
        let key = ncxURL.deletingLastPathComponent().appendingPathComponent(src).standardizedFileURL.path
        if tocByHref[key] == nil {
          tocByHref[key] = decodeEntities(label).replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        }
      }
    }

    var hrefs: [String] = []
    let manifest = firstMatchDicts(opf, #"<item\b[^>]*>"#).reduce(into: [String: String]()) { m, tag in
      if let id = firstMatch(tag, #"id="([^"]+)""#), let href = firstMatch(tag, #"href="([^"]+)""#) { m[id] = href }
    }
    for tag in matches(opf, #"<itemref\b[^>]*>"#) {
      if let idref = firstMatch(tag, #"idref="([^"]+)""#), let href = manifest[idref] { hrefs.append(href) }
    }
    if hrefs.isEmpty {
      hrefs = manifest.values.filter { $0.lowercased().hasSuffix(".xhtml") || $0.lowercased().hasSuffix(".html") || $0.lowercased().hasSuffix(".htm") }
    }

    var book = ""
    var chapters: [EpubChapter] = []
    for href in hrefs {
      let file = opfDir.appendingPathComponent(href).standardizedFileURL
      guard var html = try? String(contentsOf: file, encoding: .utf8) else { continue }
      html = html.replacingOccurrences(of: "<head[\\s\\S]*?</head>", with: "", options: .regularExpression)
      html = html.replacingOccurrences(of: "<(script|style)[\\s\\S]*?</\\1>", with: "", options: .regularExpression)
      // Chapter title (first <h1>/<h2>/<title>) as a page-break heading.
      let heading = (firstMatch(html, #"<h[12][^>]*>([\\s\\S]*?)</h[12]>"#) ?? firstMatch(html, #"<title>([\\s\\S]*?)</title>"#) ?? "")
        .replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
        .trimmingCharacters(in: .whitespacesAndNewlines)
      html = html.replacingOccurrences(of: "<br\\s*/?>", with: "\n", options: .regularExpression)
      html = html.replacingOccurrences(of: "</(p|div|h[1-6]|li|blockquote|section)>", with: "\n\n", options: .regularExpression)
      html = html.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
      html = decodeEntities(html)
      html = html.replacingOccurrences(of: "[ \\t]+", with: " ", options: .regularExpression)
      html = html.replacingOccurrences(of: "\n{3,}", with: "\n\n", options: .regularExpression)
        .trimmingCharacters(in: .whitespacesAndNewlines)
      guard html.count > 40 else { continue }
      // Always break between spine files, or the previous file's last line
      // glues onto the next file's opening "Chapter N" line.
      if !book.isEmpty && !book.hasSuffix("\n\n") { book += book.hasSuffix("\n") ? "\n" : "\n\n" }
      let start = book.count
      // File-name headings ("C3P") are not chapter titles; toc still names it.
      let junkHeading = heading.count <= 6 && !heading.contains(where: { $0 == " " || $0.isNewline })
        && !heading.lowercased().hasPrefix("part")
      if !heading.isEmpty && heading.count < 90 && !junkHeading { book += "\n\n" + heading.uppercased() + "\n\n" }
      book += html
      let title = tocByHref[file.path] ?? (heading.count < 90 ? heading : "")
      let junkTitle = title.count <= 6 && !title.contains(where: { $0 == " " || $0.isNewline })
      if !title.isEmpty && !junkTitle { chapters.append(EpubChapter(title: title, offset: start)) }
    }
    guard book.count > 200 else { throw APIError.http(0, "epub had no readable text") }
    // Offsets must increase; keep the first entry per position.
    var mono: [EpubChapter] = []
    for c in chapters where mono.isEmpty || c.offset > mono[mono.count - 1].offset { mono.append(c) }
    return (book, mono)
  }

  /// Word-boundary pagination sized for the current font.
  nonisolated static func paginate(_ text: String) -> [String] {
    let per = 1400
    var pages: [String] = []
    var rest = Substring(text)
    while !rest.isEmpty {
      if rest.count <= per { pages.append(String(rest.trimmingCharacters(in: .whitespacesAndNewlines))); break }
      // Prefer a paragraph end in the last half of the page, else a word end
      // in its final quarter — always SEARCH-BOUNDED to this page.
      let at: (Int) -> String.Index = { rest.index(rest.startIndex, offsetBy: $0, limitedBy: rest.endIndex) ?? rest.endIndex }
      var cut = at(per)
      if let para = rest[at(per / 2)..<at(per)].lastIndex(of: "\n") {
        cut = rest.index(after: para)
      } else if let space = rest[at(per * 3 / 4)..<at(per)].lastIndex(of: " ") {
        cut = rest.index(after: space)
      }
      pages.append(String(rest[rest.startIndex..<cut].trimmingCharacters(in: .whitespacesAndNewlines)))
      rest = rest[cut...]
    }
    return pages.filter { !$0.isEmpty }
  }

  // Tiny regex helpers (nonisolated-safe).
  nonisolated private static func matches(_ s: String, _ re: String) -> [String] {
    guard let m = try? NSRegularExpression(pattern: re) else { return [] }
    let ns = s as NSString
    return m.matches(in: s, range: NSRange(location: 0, length: ns.length))
      .map { ns.substring(with: $0.range) }
  }
  nonisolated private static func firstMatch(_ s: String, _ re: String) -> String? {
    guard let m = try? NSRegularExpression(pattern: re),
          let first = m.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)),
          first.numberOfRanges >= 2,
          let r = Range(first.range(at: 1), in: s) else { return nil }
    return String(s[r])
  }
  nonisolated private static func firstMatchDicts(_ s: String, _ re: String) -> [String] { matches(s, re) }

  nonisolated private static func decodeEntities(_ s: String) -> String {
    var out = s
    let named: [String: String] = ["&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"",
                                   "&apos;": "'", "&nbsp;": " ", "&mdash;": "—", "&ndash;": "–",
                                   "&hellip;": "…", "&rsquo;": "’", "&lsquo;": "‘",
                                   "&ldquo;": "“", "&rdquo;": "”"]
    for (k, v) in named { out = out.replacingOccurrences(of: k, with: v) }
    // Numeric entities (&#8217; / &#x2019;)
    if let re = try? NSRegularExpression(pattern: "&#(x?)([0-9a-fA-F]+);") {
      let ns = out as NSString
      var result = ""
      var last = 0
      re.enumerateMatches(in: out, range: NSRange(location: 0, length: ns.length)) { m, _, _ in
        guard let m, m.numberOfRanges >= 3 else { return }
        result += ns.substring(with: NSRange(location: last, length: m.range.location - last))
        let hex = ns.substring(with: m.range(at: 2))
        let isHex = ns.substring(with: m.range(at: 1)) == "x"
        if let code = Int(hex, radix: isHex ? 16 : 10), let scalar = Unicode.Scalar(code) {
          result.append(Character(scalar))
        }
        last = m.range.location + m.range.length
      }
      result += ns.substring(from: last)
      out = result
    }
    return out
  }
}

// MARK: - Reader UI

/// Full-window reader: pages track the voice, page turns move the voice.
struct ReaderOverlay: View {
  let bookID: String
  @Environment(LibraryStore.self) private var store
  @Environment(PlayerModel.self) private var player
  @State private var model = ReaderModel()
  @State private var finding = false

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 12) {
        Button {
          store.readerOpen = false
        } label: {
          Label("Player", systemImage: "chevron.backward")
        }
        Spacer()
        Text(player.title).font(.headline).foregroundStyle(Theme.text).lineLimit(1)
        Spacer()
        Button { model.jumpToAudio() } label: { Image(systemName: "play.headphones") }
          .help("Jump to the audio position")
        Button("A−") { model.fontSize = max(13, model.fontSize - 2) }
        Button("A+") { model.fontSize = min(28, model.fontSize + 2) }
      }
      .padding(.horizontal, 18).padding(.vertical, 10)
      .background(Theme.card)

      content

      if player.bookId == bookID && player.duration > 0 {
        VStack(spacing: 2) {
          ProgressView(value: min(1, player.position / player.duration)).tint(Theme.accent)
          HStack {
            Text(PlayerBar.time(player.position)).font(.caption).foregroundStyle(Theme.dim)
            Spacer()
            Text(PlayerBar.time(player.duration)).font(.caption).foregroundStyle(Theme.dim)
          }
        }
        .padding(.horizontal, 18).padding(.bottom, 10)
      }
    }
    .background(Theme.bg)
    .onAppear { if !finding { model.open(bookId: bookID) } }
    .onChange(of: player.position) { _, _ in
      if case .ready = model.state { model.followAudio() }
    }
    .onChange(of: player.isPlaying) { _, playing in
      model.playStateChanged(playing: playing)
    }
    .focusable()
    .focusEffectDisabled()
    .onKeyPress(.leftArrow) { turn(model.currentPage - 1); return .handled }
    .onKeyPress(.rightArrow) { turn(model.currentPage + 1); return .handled }
    .onKeyPress(.space) { player.toggle(); return .handled }
  }

  private func turn(_ page: Int) {
    let clamped = min(max(0, page), model.pageCount - 1)
    model.userTurned(to: clamped, store: store, player: player)
  }

  @ViewBuilder private var content: some View {
    if finding {
      FindEBookView(bookID: bookID) {
        finding = false
        model.open(bookId: bookID)
      }
    } else {
      stateContent
    }
  }

  @ViewBuilder private var stateContent: some View {
    if case .ready = model.state {
      VStack(spacing: 0) {
        ScrollView {
          if !model.chapterTitle.isEmpty {
            HStack {
              Text(model.chapterTitle)
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.dim)
                .textCase(.uppercase)
              Spacer()
            }
            .padding(.bottom, 6)
          }
          Text(model.pages.indices.contains(model.currentPage) ? model.pages[model.currentPage] : "")
            .font(.system(size: model.fontSize, design: .serif))
            .lineSpacing(model.fontSize * 0.5)
            .foregroundStyle(Theme.text)
            .textSelection(.enabled)
            .frame(maxWidth: 680, alignment: .leading)
            .padding(30)
            .frame(maxWidth: .infinity)
        }
        HStack(spacing: 16) {
          Button { turn(model.currentPage - 1) } label: { Image(systemName: "chevron.backward") }
            .disabled(model.currentPage == 0)
          Text("Page \(model.currentPage + 1) of \(model.pageCount)")
            .font(.callout).foregroundStyle(Theme.sub)
            .frame(minWidth: 120)
          Button { turn(model.currentPage + 1) } label: { Image(systemName: "chevron.forward") }
            .disabled(model.currentPage >= model.pageCount - 1)
          Menu {
            ForEach(Array(model.chapters.enumerated()), id: \.offset) { _, c in
              Button(c.title.isEmpty ? "Page \(c.page + 1)" : c.title) { turn(c.page) }
            }
          } label: {
            Text(model.chapterTitle.isEmpty ? "Chapters" : model.chapterTitle)
              .font(.callout)
              .lineLimit(1)
          }
          .disabled(model.chapters.isEmpty)
          .help("Jump to any chapter")
          Spacer()
          Button("Find another edition…") { finding = true }
            .font(.callout)
        }
        .padding(.horizontal, 22).padding(.vertical, 10)
        .background(Theme.card)
      }
    } else if case .failed(let msg) = model.state {
      if msg == "no-ebook" {
        FindEBookView(bookID: bookID) {
          finding = false
          model.open(bookId: bookID)
        }
      } else {
        VStack(spacing: 12) {
          Image(systemName: "book")
            .font(.system(size: 36)).foregroundStyle(Theme.dim)
          Text(msg).foregroundStyle(Theme.sub).multilineTextAlignment(.center)
          HStack {
            Button("Try again") { model.open(bookId: bookID) }
            Button("Find another ebook…") { finding = true }
          }
        }
        .padding(30)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    } else {
      VStack(spacing: 10) {
        ProgressView().tint(Theme.accent)
        Text("Opening the ebook…").foregroundStyle(Theme.sub)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }
}

/// "Find eBook" screen: Gutenberg + Internet Archive + Pirate Bay results
/// with one-tap Get; shown when a book has no ebook (or to replace it).
struct FindEBookView: View {
  let bookID: String
  var onFound: () -> Void

  @State private var query = ""
  @State private var sections: [(source: String, hits: [EbookHit])] = []
  @State private var busy = false
  @State private var searched = false
  @State private var lib = EbookLibrary.shared

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass").foregroundStyle(Theme.dim)
        TextField("Search ebooks…", text: $query)
          .textFieldStyle(.plain)
          .onSubmit { run() }
        Button { run() } label: { Image(systemName: "arrow.clockwise") }
          .disabled(busy)
      }
      .padding(10)
      .background(RoundedRectangle(cornerRadius: 8).fill(Theme.card))
      .padding([.horizontal, .top], 16)

      // Login-walled sources: browser does those; Import brings the file back.
      HStack(spacing: 8) {
        Button {
          let panel = NSOpenPanel()
          panel.allowsMultipleSelection = false
          panel.canChooseDirectories = false
          panel.message = "Choose the ebook you downloaded in the browser"
          panel.allowedFileTypes = ["epub", "txt", "pdf", "mobi", "azw3", "fb2"]
          if panel.runModal() == .OK, let url = panel.url,
             EbookLibrary.shared.importFile(url, for: bookID) != nil {
            onFound()
          }
        } label: { Label("Import file…", systemImage: "square.and.arrow.down") }
        Spacer()
        ForEach(EbookSearch.browserLinks(query.isEmpty ? ((LibraryStore.shared.library[bookID]?["title"] as? String) ?? "") : query), id: \.name) { link in
          Button("\(link.name) ↗") {
            if let u = URL(string: link.url) { NSWorkspace.shared.open(u) }
          }
          .buttonStyle(.link)
        }
      }
      .padding(.horizontal, 16)
      .padding(.top, 6)

      if busy {
        Spacer(); ProgressView().tint(Theme.accent); Spacer()
      } else {
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 4) {
            ForEach(sections, id: \.source) { section in
              if !section.hits.isEmpty {
                Text(section.source)
                  .font(.headline).foregroundStyle(Theme.sub)
                  .padding(.top, 12).padding(.bottom, 2)
                ForEach(section.hits) { hit in row(hit) }
              }
            }
            if searched && sections.allSatisfy({ $0.hits.isEmpty }) {
              ContentUnavailableView("No ebooks found",
                systemImage: "book.closed",
                description: Text("Try different words from the title, or another source."))
                .padding(.top, 40)
            }
          }
          .padding(.horizontal, 16).padding(.bottom, 16)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .onAppear {
      if query.isEmpty {
        // Book titles carry " - Author" on the phone grid — keep it, search
        // engines handle it; strip the reader-only suffix for tidiness.
        query = Self.cleanTitle(storeTitle())
      }
      run()
    }
  }

  @Environment(LibraryStore.self) private var store

  private func storeTitle() -> String {
    (store.entry(bookID)?["title"] as? String) ?? "ebook"
  }

  private static func cleanTitle(_ t: String) -> String {
    t.components(separatedBy: " - ").first ?? t
  }

  @ViewBuilder private func row(_ hit: EbookHit) -> some View {
    HStack(spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        Text(hit.title).font(.callout).foregroundStyle(Theme.text).lineLimit(2)
        HStack(spacing: 6) {
          Text(hit.subtitle).font(.caption).foregroundStyle(Theme.dim).lineLimit(1)
          if let s = hit.sizeText {
            Text("•").font(.caption).foregroundStyle(Theme.dim)
            Text(s).font(.caption).foregroundStyle(Theme.dim)
          }
        }
      }
      Spacer()
      if let frac = lib.downloading[hit.key] {
        ProgressView(value: frac).progressViewStyle(.circular)
          .tint(Theme.good).controlSize(.small).frame(width: 26)
      } else {
        Button("Get") {
          Task {
            await lib.fetch(hit: hit, for: bookID)
            if lib.justDownloadedID == bookID { onFound() }
          }
        }
      }
    }
    .padding(.vertical, 6).padding(.horizontal, 10)
    .background(RoundedRectangle(cornerRadius: 8).fill(Theme.card.opacity(0.6)))
  }

  private func run() {
    let q = query.trimmingCharacters(in: .whitespaces)
    guard !q.isEmpty, !busy else { return }
    busy = true
    Task {
      let result = await EbookSearch.search(q)
      sections = result
      busy = false
      searched = true
    }
  }
}
