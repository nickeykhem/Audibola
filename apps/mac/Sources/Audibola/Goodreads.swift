// Goodreads.swift — port of src/solo/goodreads.js. The Goodreads shelf widget
// page (no API key, no login) is the Discover feed: a JS snippet carrying
// `var widget_code = '<escaped HTML>'` with the shelf entries. Mac always
// asks for big covers: coverCut(bigScreen) → "_SX1000_" (goodreads.js says
// only phones pay for the 600px cut).
import Foundation

public struct GrBook {
  public var grBookId: String
  public var title: String
  public var author: String
  public var poster: String?
  public var stars: Int?
}

/// engine-shaped Discover row (latestFromGoodreads' results).
public struct GoodreadsRow: Identifiable {
  public var id: String { "gr:\(grBookId)" }
  public var source = "Goodreads"
  public var title: String
  public var author: String
  public var poster: String?
  public var grBookId: String
  public var stars: Int?
  /// What a shelf tap runs (title + first author) — the import search string.
  public var search: String
}

public enum Goodreads {
  /// coverCut() with the Mac treated as big screen (shortest side ≥ 520).
  public static let coverCut = "_SX1000_"

  /// parseGoodreadsUserId: bare id, or a pasted profile/widget URL.
  public static func parseUserId(_ input: String?) -> String? {
    let s = (input ?? "").trimmingCharacters(in: .whitespaces)
    if s.isEmpty { return nil }
    if let m = (try! RX("user/show/(\\d+)")).first(s) { return RX.g(m, s, 1) }
    if let m = (try! RX("^(\\d+)$")).first(s) { return RX.g(m, s, 1) }
    if let m = (try! RX("^\\/?(\\d+)\\/[a-z0-9-]*$", [.caseInsensitive])).first(s) { return RX.g(m, s, 1) }
    return nil
  }

  /// goodreadsWidgetUrl — widget_id only namespaces CSS; keep it fresh per call.
  public static func widgetUrl(_ userId: String, shelf: String = "to-read", count: Int = 40) -> String {
    // JS: String(shelf||"to-read").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-")
    var slug = shelf.trimmingCharacters(in: .whitespaces).lowercased()
    if slug.isEmpty { slug = "to-read" }
    slug = slugRe.replace(slug) { _, _ in "-" }
    let n = max(1, min(100, count))
    return "https://www.goodreads.com/review/custom_widget/\(jsURIComponent(userId))"
      + "?shelf=\(jsURIComponent(slug))&widget_id=\(jsNow())"
      + "&num_books=\(n)&sort=date_added&order=d&cover_size=small&use_https=true"
  }

  private static let slugRe = try! RX("[^a-z0-9_-]+")

  /// decodeEntities in goodreads.js (same order, same entities).
  static func decodeEntities(_ s: String) -> String {
    var out = s
      .replacingOccurrences(of: "&amp;", with: "&")
      .replacingOccurrences(of: "&lt;", with: "<")
      .replacingOccurrences(of: "&gt;", with: ">")
      .replacingOccurrences(of: "&quot;", with: "\"")
    // &#x27;|&#39;|&apos;|&#0?39; → ' (single alternation, BEFORE the numeric
    // pass — otherwise &#39; would fall through to &#(\d+);).
    out = entityApos.replace(out) { _, _ in "'" }
    // &#(\d+); → String.fromCodePoint(Number(d) || 32) — &#0; becomes a space.
    out = numericEntity.replace(out) { full, m in
      let d = Int(RX.g(m, full, 1) ?? "") ?? 0
      guard d != 0, let u = UnicodeScalar(d) else { return " " }
      return String(Character(u))
    }
    out = out.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return out.trimmingCharacters(in: .whitespaces)
  }

  private static let entityApos = try! RX("&#x27;|&#39;|&apos;|&#0?39;")
  private static let numericEntity = try! RX("&#(\\d+);")

  /// stripTags in goodreads.js.
  static func stripTags(_ s: String) -> String {
    decodeEntities((try! RX("<[^>]*>")).replace(s) { _, _ in "" })
  }

  /// unwrapWidgetCode in goodreads.js — scans the JS string literal(s) after
  /// `var widget_code`, following `+= '…'` continuations (up to 40 chunks).
  static func unwrapWidgetCode(_ text: String) -> String? {
    let chars = Array(text)
    // text.indexOf("var widget_code")
    let needle = Array("var widget_code")
    var at = -1
    if chars.count >= needle.count {
      for i in 0...(chars.count - needle.count) where Array(chars[i..<i + needle.count]) == needle {
        at = i; break
      }
    }
    if at == -1 { return nil }
    var out = ""
    var pos = at
    var guardCount = 0
    while guardCount < 40 && pos != -1 {
      guardCount += 1
      var open = -1
      for i in pos..<chars.count where chars[i] == "'" { open = i; break }
      if open == -1 { break }
      var i = open + 1
      var body = ""
      while i < chars.count {
        let ch = chars[i]
        if ch == "\\" {
          body.append(ch)
          if i + 1 < chars.count { body.append(chars[i + 1]) }
          i += 2
          continue
        }
        if ch == "'" { break }
        body.append(ch)
        i += 1
      }
      out += body
      pos = -1
      // tail = text.slice(i + 1, i + 40); /^\s*\+?=\s*'/
      let tailStart = min(i + 1, chars.count)
      let tailEnd = min(i + 40, chars.count)
      let tail = String(chars[tailStart..<tailEnd])
      if let m = (try! RX("^\\s*\\+?=\\s*'")).first(tail), let r = Range(m.range, in: tail) {
        pos = i + (RX.g(m, tail, 0) ?? "").count // JS: i + 1 + m[0].length - 1
      }
    }
    if out.isEmpty { return nil }
    // out.replace(/\\(["'\\/])/g, "$1")
    var unescaped = ""
    var i = out.startIndex
    while i < out.endIndex {
      let ch = out[i]
      if ch == "\\", out.index(after: i) < out.endIndex {
        let next = out[out.index(after: i)]
        if "\"'\\/".contains(next) {
          unescaped.append(next)
          i = out.index(after: i)
          continue
        }
      }
      unescaped.append(ch)
      i = out.index(after: i)
    }
    return unescaped
      .replacingOccurrences(of: "\\n", with: "\n")
      .replacingOccurrences(of: "\\t", with: " ")
  }

  // Block regexes, verbatim from parseGoodreadsWidget.
  static let containerSplit = try! RX("gr_custom_each_container_\\d+")
  static let titleRe = try! RX("gr_custom_title_\\d+[^>]*>[\\s\\S]*?<a[^>]*>([\\s\\S]*?)</a>")
  static let authorReA = try! RX("gr_custom_author_\\d+[^>]*>[\\s\\S]*?<a[^>]*>([\\s\\S]*?)</a>")
  static let authorReB = try! RX("gr_custom_author_\\d+[^>]*>([\\s\\S]*?)</div>")
  static let coverRe = try! RX("<img[^>]+src=\"([^\"]+gr-assets[^\"]+)\"")
  static let sxRe = try! RX("_SX\\d+_")
  static let idRe = try! RX("/(\\d+)(?:\\._|\\.jpg)")
  static let reviewRe = try! RX("/review/show/(\\d+)")
  static let starBlockRe = try! RX("staticStars[\\s\\S]*?</span>")
  static let starImgRe = try! RX("<img[^>]+src=\"[^\"]*star(?!_inactive)[^\"]*\"")

  /// parseGoodreadsWidget: one block per book. nil = "not the widget snippet".
  public static func parseWidget(_ text: String) -> [GrBook]? {
    guard let html = unwrapWidgetCode(text) else { return nil }
    let blocks = containerSplit.split(html).dropFirst()
    var out: [GrBook] = []
    for block in blocks {
      guard let titleM = titleRe.first(block),
            let title = RX.g(titleM, block, 1).map(stripTags), !title.isEmpty else { continue }
      var author = ""
      if let aM = authorReA.first(block) { author = RX.g(aM, block, 1).map(stripTags) ?? "" }
      else if let aM = authorReB.first(block) { author = RX.g(aM, block, 1).map(stripTags) ?? "" }
      author = (try! RX("^\\s*by\\s+", [.caseInsensitive])).replace(author) { _, _ in "" }
      var poster: String? = nil
      if let cM = coverRe.first(block), let src = RX.g(cM, block, 1) {
        poster = sxRe.replace(decodeEntities(src)) { _, _ in coverCut }
      }
      // The book id lives in the cover path: …/books/<ts>l/<bookId>._SX50_.jpg
      var grBookId: String? = poster.flatMap { p in idRe.first(p).flatMap { RX.g($0, p, 1) } }
      if grBookId == nil, let rM = reviewRe.first(block) {
        grBookId = RX.g(rM, block, 1).map { "r\($0)" }
      }
      var stars: Int? = nil
      if let sM = starBlockRe.first(block), let sFull = Range(sM.range, in: block) {
        let n = starImgRe.all(String(block[sFull])).count
        stars = n > 0 ? n : nil
      }
      guard let grBookId else { continue }
      out.append(GrBook(grBookId: grBookId, title: title, author: author, poster: poster, stars: stars))
    }
    return out
  }

  /// Map one parsed shelf book to the engine-shaped Discover row (extracted
  /// from latestFromGoodreads so the mapping is unit-testable).
  public static func row(from b: GrBook) -> GoodreadsRow {
    var search = b.title
    if !b.author.isEmpty {
      // first author only: split on /\s*&\s*|\s+and\s+/
      let firstAuthor = (try! RX("\\s*&\\s*|\\s+and\\s+")).split(b.author).first?
        .trimmingCharacters(in: .whitespaces) ?? ""
      search += " \(firstAuthor)"
    }
    search = search.split(whereSeparator: \.isWhitespace).joined(separator: " ")
      .trimmingCharacters(in: .whitespaces)
    return GoodreadsRow(title: b.title, author: b.author, poster: b.poster,
                        grBookId: b.grBookId, stars: b.stars, search: search)
  }

  /// latestFromGoodreads — one polite request → Discover rows. Throws the same
  /// user-facing errors as the RN app (grUnset / grShape).
  public static func latest(userId: String?, shelf: String = "to-read", count: Int = 40) async throws -> [GoodreadsRow] {
    guard let id = parseUserId(userId) else {
      throw APIError.http(0, "Add your Goodreads user number (from your profile link) in Settings.")
    }
    let html: String
    do {
      html = try await fetchText(widgetUrl(id, shelf: shelf, count: count))
    } catch {
      throw APIError.http(0, "Couldn't reach Goodreads — check the connection.")
    }
    guard let parsed = parseWidget(html) else {
      throw APIError.http(0, "Goodreads answered something unexpected — the shelf widget may have changed.")
    }
    return parsed.map(row(from:))
  }
}
