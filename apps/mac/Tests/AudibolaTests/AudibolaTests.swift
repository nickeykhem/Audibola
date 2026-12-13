// AudibolaTests — behavior inherited from the RN app must match it exactly.
// The KnownVectors oracle in Vectors.swift was generated with Python from the
// exact JSON.stringify payloads src/solo/itemid.js produces.
import XCTest
@testable import Audibola

final class AudibolaTests: XCTestCase {
  // MARK: itemid.js — ids must be byte-identical across devices to merge.

  func testTbabIdMatchesJsVector() {
    let id = ItemId.encode(TorrentItem(infohash: "abc", name: "Test"))
    XCTAssertEqual(id, "tbab:" + KnownVectors.tbabBasic)
  }

  func testTbabIdUnicodeKeyOrderMatchesJsVector() {
    let item = TorrentItem(
      infohash: "HASH123",
      magnet: "magnet:?xt=1",
      name: "日式 サウンド 🎧",
      format: "MP3",
      detailUrl: "https://x.y/z"
    )
    XCTAssertEqual(ItemId.encode(item), "tbab:" + KnownVectors.tbabUnicode)
  }

  func testArchiveIdMatchesJsVector() {
    XCTAssertEqual(
      ItemId.encodeArchive(archiveId: "testbook", name: "Test Book"),
      "arv:" + KnownVectors.arvBasic
    )
  }

  func testDecodeRoundTrip() throws {
    let id = ItemId.encode(TorrentItem(
      infohash: "HASH123", magnet: "magnet:?xt=1",
      name: "日式 サウンド 🎧", format: "MP3", detailUrl: "https://x.y/z"
    ))
    let d = try XCTUnwrap(ItemId.decode(id))
    XCTAssertEqual(d.infohash, "HASH123")
    XCTAssertEqual(d.name, "日式 サウンド 🎧")
    XCTAssertEqual(d.format, "MP3")
    XCTAssertEqual(d.detailUrl, "https://x.y/z")
    XCTAssertFalse(d.legacyComic)
  }

  func testDecodeRejectsJunk() {
    XCTAssertNil(ItemId.decode("tbab:%%%not-base64-json%%%"))
    XCTAssertNil(ItemId.decode("nope:whatever"))
  }

  // MARK: archiveorg.js — the search URL must stay byte-exact.

  func testArchiveSearchUrlMatchesVector() throws {
    let (url, rows) = try XCTUnwrap(ArchiveAPI.searchParams("moby dick"))
    XCTAssertEqual(url, KnownVectors.searchURL0)
    XCTAssertEqual(rows, 24)
  }

  // MARK: engine.js parseNameParts / prettyName

  func testPrettyNameStripsNoise() {
    XCTAssertEqual(prettyName("Dune [Unabridged] (abridged) - Frank Herbert"),
                   "Dune - Frank Herbert")
  }

  func testParseNamePartsSplitsTitleAuthor() {
    let (title, author) = parseNameParts("Dune unabridged mp3 - Herbert")
    XCTAssertEqual(title, "Dune")
    XCTAssertEqual(author, "Herbert")
  }

  func testParseNamePartsNoDivider() {
    let (title, author) = parseNameParts("Neuromancer")
    XCTAssertEqual(title, "Neuromancer")
    XCTAssertNil(author)
  }

  // MARK: library.js mergeBackupBooks — newest lastPlayed wins.

  func testMergeAddsThenPrefersNewerLastPlayed() {
    var lib: [String: JSONDict] = [:]
    let remote: JSONDict = ["id": "b1", "title": "Book",
                  "progress": ["position": 50.0, "lastPlayed": 200.0, "finished": false] as JSONDict]
    var res = Backup.mergeBooks(into: &lib, books: [remote])
    XCTAssertEqual(res.added, 1)

    // Older news must not clobber newer local progress.
    let older: JSONDict = ["id": "b1", "title": "Book",
                 "progress": ["position": 10.0, "lastPlayed": 100.0, "finished": false] as JSONDict]
    res = Backup.mergeBooks(into: &lib, books: [older])
    XCTAssertEqual(res.updated, 0)
    let progress1 = (lib["b1"]!["progress"] as? JSONDict) ?? [:]
    XCTAssertEqual(asNum(progress1["position"]), 50)

    // Newer wins.
    let newer: JSONDict = ["id": "b1", "title": "Book",
                 "progress": ["position": 80.0, "lastPlayed": 300.0, "finished": false] as JSONDict]
    res = Backup.mergeBooks(into: &lib, books: [newer])
    XCTAssertEqual(res.updated, 1)
    let progress2 = (lib["b1"]!["progress"] as? JSONDict) ?? [:]
    XCTAssertEqual(asNum(progress2["position"]), 80)
  }

  func testMergeUnionsBookmarks() {
    var lib: [String: JSONDict] = ["b1": ["id": "b1", "title": "Book",
      "bookmarks": [["createdAt": 1.0, "position": 5.0] as JSONDict]] as JSONDict]
    let remote: JSONDict = ["id": "b1", "title": "Book",
      "bookmarks": [["createdAt": 1.0, "position": 5.0] as JSONDict, ["createdAt": 2.0, "position": 9.0] as JSONDict]] as JSONDict
    let res = Backup.mergeBooks(into: &lib, books: [remote])
    XCTAssertEqual(res.updated, 1)
    let marks = (lib["b1"]!["bookmarks"] as? [JSONDict]) ?? []
    XCTAssertEqual(marks.count, 2)
  }

  // MARK: goodreads.js

  func testParseUserIdMatchesJsAcceptedForms() throws {
    XCTAssertEqual(Goodreads.parseUserId("41427358"), "41427358")
    XCTAssertEqual(
      Goodreads.parseUserId("https://www.goodreads.com/user/show/41427358-nickey"),
      "41427358"
    )
    // Same as JS: other URL shapes (review/list) are NOT parsed.
    XCTAssertNil(Goodreads.parseUserId("https://www.goodreads.com/review/list/41427358?shelf=read-now"))
  }

  // MARK: EBook.swift — search query hygiene (mirrors src/ebooks.js tests)

  func testSanitizeQueryCutsLibraryNoise() {
    XCTAssertEqual(EbookSearch.sanitizeQuery("Kill Me If You Can Book 1 - Cody Bray"), "Kill Me If You Can")
    XCTAssertEqual(EbookSearch.sanitizeQuery("Dune Book 1 - Frank Herbert"), "Dune")
    XCTAssertEqual(EbookSearch.sanitizeQuery("Dune (1965) - Frank Herbert"), "Dune")
    XCTAssertEqual(EbookSearch.sanitizeQuery("Nineteen Eighty-Four - George Orwell 1949"), "Nineteen Eighty-Four")
  }
  func testSanitizeQueryNeverEmptiesATitle() {
    XCTAssertEqual(EbookSearch.sanitizeQuery("1984 - George Orwell"), "1984")
    XCTAssertEqual(EbookSearch.sanitizeQuery(""), "")
  }
  func testIaQueryVariantsNoTilde() {
    let v = EbookSearch.iaQueryVariants("Dune")
    XCTAssertEqual(v.first, "title:(\"Dune\") AND mediatype:(texts)")
    XCTAssertEqual(v.count, 2)
    XCTAssertFalse(v.joined().contains("~")) // ~ 400s on archive.org
  }

  func testBrowserLinksUseSanitizedTitle() {
    let links = EbookSearch.browserLinks("Kill Me If You Can Book 1 - Cody Bray")
    XCTAssertEqual(links.count, 2)
    XCTAssertEqual(links[0].url, "https://z-library.sk/search/Kill%20Me%20If%20You%20Can")
    XCTAssertEqual(links[1].url, "https://annas-archive.org/search?q=Kill%20Me%20If%20You%20Can")
    XCTAssertTrue(EbookSearch.browserLinks("").isEmpty)
  }

  @MainActor
  func testImportFileRejectsNonEbooks() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("drop-\(UUID().uuidString).jpg")
    try Data("x".utf8).write(to: tmp)
    defer { try? FileManager.default.removeItem(at: tmp) }
    XCTAssertNil(EbookLibrary.shared.importFile(tmp, for: "test:\(UUID().uuidString)"))
  }

  // MARK: smart sync (mirrors the mobile tests)

  func testAnchoredPageForFallsBackToProportional() {
    XCTAssertEqual(EbookSync.pageFor([], position: 50, duration: 100, pageCount: 10), 5)
    XCTAssertEqual(EbookSync.positionFor([], page: 5, pageCount: 10, duration: 100), 55, accuracy: 0.001)
  }

  func testAnchorsBendTheMapBothWays() {
    let a = [SyncAnchor(pos: 1000, page: 10), SyncAnchor(pos: 2000, page: 20)]
    XCTAssertEqual(EbookSync.pageFor(a, position: 1000, duration: 9999, pageCount: 100), 10)
    XCTAssertEqual(EbookSync.pageFor(a, position: 1500, duration: 9999, pageCount: 100), 15)
    XCTAssertEqual(EbookSync.pageFor(a, position: 2000, duration: 9999, pageCount: 100), 20)
    XCTAssertEqual(EbookSync.positionFor(a, page: 15, pageCount: 100, duration: 9999), 1500, accuracy: 0.001)
  }

  func testMidBookAnchorsNeverClampAtTheEnds() {
    // "Stuck on one page" regression: outside the learned range the map must
    // stay proportional (implied ends), never flat.
    let a = [SyncAnchor(pos: 1200, page: 12), SyncAnchor(pos: 2400, page: 26)]
    XCTAssertEqual(EbookSync.pageFor(a, position: 0, duration: 7200, pageCount: 774), 0)
    XCTAssertEqual(EbookSync.pageFor(a, position: 1200, duration: 7200, pageCount: 774), 12)
    XCTAssertEqual(EbookSync.pageFor(a, position: 7200, duration: 7200, pageCount: 774), 773)
    var prev = -1
    var pos = 0.0
    while pos <= 7200 {
      let p = EbookSync.pageFor(a, position: pos, duration: 7200, pageCount: 774)
      XCTAssertGreaterThanOrEqual(p, prev)
      prev = p
      pos += 60
    }
    XCTAssertEqual(prev, 773)
    XCTAssertEqual(EbookSync.positionFor(a, page: 773, pageCount: 774, duration: 7200), 7200, accuracy: 0.001)
  }

  func testNormalizeAnchorsSortsDropsJunkKeepsMonotone() {
    let n = EbookSync.normalize([
      SyncAnchor(pos: 200, page: 5), SyncAnchor(pos: 100, page: 9), SyncAnchor(pos: 300, page: 7),
      SyncAnchor(pos: -1, page: 1),
    ])
    XCTAssertEqual(n, [SyncAnchor(pos: 100, page: 9)])
  }

  func testAddAnchorDedupsAndThins() {
    var a = [SyncAnchor(pos: 100, page: 5)]
    a = EbookSync.add(a, pos: 110, page: 6) // near-duplicate
    XCTAssertEqual(a, [SyncAnchor(pos: 100, page: 5)])
    a = EbookSync.add(a, pos: 5000, page: 50)
    XCTAssertEqual(a.count, 2)
    for i in 0..<40 { a = EbookSync.add(a, pos: 6000 + Double(i * 60), page: 60 + i) }
    XCTAssertLessThanOrEqual(a.count, 12)
    XCTAssertEqual(a.last, SyncAnchor(pos: 6000 + 39 * 60, page: 99))
  }

  func testAnchorsRoundTripThroughSyncJSON() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("sync-\(UUID().uuidString)")
    let url = dir.appendingPathComponent("sync.json")
    defer { try? FileManager.default.removeItem(at: dir) }
    let anchors = [SyncAnchor(pos: 1, page: 2)]
    EbookSync.save(anchors, to: url)
    XCTAssertEqual(EbookSync.load(from: url), anchors)
  }

  func testChapterPagesFromHeadingsWithTocNumbering() {
    let pages = ["FRONT\nx", "CHAPTER 1\nOnce upon", "middle", "CHAPTER 2\nThen"]
    let chs = EbookChapters.withPages(pages, [
      EpubChapter(title: "Front", offset: 0),
      EpubChapter(title: "Chapter 1", offset: 10),
      EpubChapter(title: "Chapter 2", offset: 200),
    ])
    XCTAssertEqual(chs.map(\.page), [0, 1, 3])
    XCTAssertEqual(EbookChapters.titleForPage(chs, 2), "Chapter 1")
    XCTAssertEqual(EbookChapters.titleForPage(chs, 99), "Chapter 2")
  }

  func testChapterMatcherSkipsContentsAndDigitTraps() {
    // A contents page lists the chapters; "Chapter 12" must not answer "Chapter 1".
    let contents = (1...20).map { "\($0). Chapter \($0)" }.joined(separator: "\n")
    let pages = [contents, "PROLOGUE\nOnce", "CHAPTER 12\nDeep", "CHAPTER 1\nStart"]
    let chs = EbookChapters.withPages(pages, [
      EpubChapter(title: "1. Chapter 1", offset: 100),
      EpubChapter(title: "12. Chapter 12", offset: 50),
    ])
    XCTAssertEqual(chs[1].page, 2) // Chapter 12 finds its own page
    XCTAssertEqual(chs[0].page, 3) // Chapter 1 skips the CHAPTER 12 trap
  }
}
