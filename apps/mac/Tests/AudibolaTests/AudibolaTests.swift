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
}
