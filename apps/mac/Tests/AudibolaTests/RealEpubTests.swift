import XCTest
@testable import Audibola

final class RealEpubTests: XCTestCase {
  func testRealZLibraryEpubChapters() throws {
    let url = URL(fileURLWithPath: "/Users/nickey/.hermes/attachments/Kill Me If You Can A LitRPG Adventure (Cody Bray) (z-library.sk, 1lib.sk, z-lib.sk).epub")
    try XCTSkipUnless(FileManager.default.fileExists(atPath: url.path))
    let (text, chapters) = try ReaderModel.epubText(url)
    XCTAssertGreaterThan(chapters.count, 10)
    for i in 1..<chapters.count { XCTAssertGreaterThan(chapters[i].offset, chapters[i - 1].offset) }
    let pages = ReaderModel.paginate(text)
    let chs = EbookChapters.withPages(pages, chapters)
    XCTAssertGreaterThan(pages.count, 100)
    let norm: (String) -> String = { s in s.uppercased().filter { ($0 >= "A" && $0 <= "Z") || ($0 >= "0" && $0 <= "9") } }
    var lastPage = -1
    for c in chs {
      XCTAssertGreaterThan(c.page, lastPage, "chapter pages must increase (\(c.title))")
      lastPage = c.page
      // The assigned page must actually contain the heading line (not an estimate).
      let t = String(norm(c.title).prefix(60))
      let bare = String(t.drop(while: { $0 >= "0" && $0 <= "9" }))
      let lines = pages[c.page].components(separatedBy: "\n").map(norm)
      let hit = lines.contains { l in
        [bare, t].contains(where: { v in v.count > 1 && (l == v || (l.hasPrefix(v) && l.count > v.count && !l[l.index(l.startIndex, offsetBy: v.count)].isNumber)) })
      }
      XCTAssertTrue(hit, "page \(c.page) should hold the heading for \(c.title)")
    }
  }
}
