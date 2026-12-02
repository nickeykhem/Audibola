// Metadata.swift — the engine glue: src/solo/engine.js shapes for the Mac,
// trimmed to the IA + TorBox paths the spec keeps (no PirateBay, no ABB).
import Foundation

/// parseNameParts in src/solo/covers.js — splits "Title - Author" torrent/
/// item names after stripping bracket noise and format chatter. Used by the
/// Search rows' author column and by TorBox.sameBook.
public func parseNameParts(_ raw: String?) -> (title: String, author: String?) {
  var s = (raw ?? "")
  s = bracketRe.replace(s) { _, _ in " " }
  s = parenRe.replace(s) { _, _ in " " }
  s = braceRe.replace(s) { _, _ in " " }
  s = narratedRe.replace(s) { _, _ in " "}
  s = noiseRe.replace(s) { _, _ in " " }
  s = underscoreRe.replace(s) { _, _ in " " }
  s = s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    .trimmingCharacters(in: .whitespaces)
  let parts = dividerRe.split(s).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
  if parts.count >= 2 {
    let author = parts.dropFirst().joined(separator: " ").trimmingCharacters(in: .whitespaces)
    return (parts[0], author.isEmpty ? nil : author)
  }
  return (s, nil)
}

private let bracketRe = try! RX("\\[[^\\]]*\\]")
private let parenRe = try! RX("\\([^)]*\\)")
private let braceRe = try! RX("\\{[^}]*\\}")
private let narratedRe = try! RX("narrated by.*$", [.caseInsensitive])
/// NOISE alternation from covers.js.
private let noiseRe = try! RX("unabridged|abridged|audio ?books?|audible|mp3|m4b|m4a|flac|aac|ogg|opus|wav|vbr|cbr|\\d+\\s?kbps|\\d+\\s?khz|retail|complete|fully chaptered", [.caseInsensitive])
private let underscoreRe = try! RX("[_]+")
/// /\s+[-–—:]\s+/ — the title/author divider.
private let dividerRe = try! RX("\\s+[-\u{2013}\u{2014}:]\\s+")

/// prettyName in engine.js — lighter than parseNameParts: keeps the author
/// tail, only drops [..] tags and (un)abridged.
public func prettyName(_ raw: String?) -> String {
  var s = (raw ?? "")
  s = prettyBracketRe.replace(s) { _, _ in "" }
  s = prettyAbridgedRe.replace(s) { _, _ in "" }
  return s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    .trimmingCharacters(in: .whitespaces)
}

private let prettyBracketRe = try! RX("\\[[^\\]]*\\]")
private let prettyAbridgedRe = try! RX("\\((?:un)?abridged\\)", [.caseInsensitive])

/// A shaped search row (engine.js shapeResult). Archive rows are always
/// cached=true (direct HTTPS — engine.js comment "they count as instant").
public struct SearchRow: Identifiable, Equatable {
  public var id: String
  public var title: String
  public var author: String?
  public var poster: String?
  public var format: String?
  public var size: Int64
  public var sizeText: String
  public var cached: Bool
  public var source: String
}

/// engine.js getStreams result (Mac subset: no hydrate, no details).
public struct StreamInfo {
  public var ready: Bool
  public var instantBlocked: Bool
  public var status: String
  public var title: String
  public var format: String?
  public var streams: [StreamFile]
}

public enum Engine {
  /// /app/search equivalent — IA only on the Mac. Archive rows keep source
  /// order (engine.js: archive keeps its own order below the torrent rows).
  /// instantOnly never filters them (archive rows are always ⚡instant).
  public static func search(_ query: String) async throws -> [SearchRow] {
    let items = try await ArchiveAPI.search(query: query)
    return items.map { shape($0) }
  }

  public static func shape(_ item: ArchiveItem) -> SearchRow {
    let parts = parseNameParts(prettyName(item.name))
    return SearchRow(
      id: ItemId.encodeArchive(archiveId: item.archiveId, name: item.name),
      title: parts.title.isEmpty ? prettyName(item.name) : parts.title,
      author: parts.author,
      poster: nil, // covers.enrichWithin (iTunes) is phone-only on the Mac build
      format: item.format,
      size: item.size,
      sizeText: TorBox.formatBytes(Double(item.size)),
      cached: true, // direct HTTPS + Range — engine.js finalize()
      source: "Archive.org"
    )
  }

  /// shelf() in engine.js → latestFromGoodreads(settings.grUser, grShelf, 40).
  public static func shelf(userId: String?, shelf: String) async throws -> [GoodreadsRow] {
    try await Goodreads.latest(userId: userId, shelf: shelf, count: 40)
  }

  /// getStreams(id) in engine.js — dispatches by id prefix. "arv:" streams
  /// straight from archive.org (no TorBox, no key); "tbab:" resolves via
  /// TorBox. Mac never sees lazy ABB rows (no detailUrl hydration needed).
  public static func getStreams(_ id: String, apiKey: String, instantOnly: Bool) async throws -> StreamInfo {
    guard let item = ItemId.decode(id) else {
      throw APIError.http(0, "Unknown book id — search again for this title.")
    }
    if item.legacyComic { throw APIError.http(0, "Comics were removed in 3.0.") }

    if let archiveId = item.archiveId {
      // engine.js: expandArchiveItem({ identifier, title: item.name }).
      let seed = ArchiveSeed(identifier: archiveId, title: item.name ?? archiveId)
      guard let done = await ArchiveAPI.expand(seed), !done.files.isEmpty else {
        throw APIError.http(0, "That Archive.org item no longer has playable audio files.")
      }
      return StreamInfo(
        ready: true, instantBlocked: false, status: "ok",
        title: prettyName(item.name), format: done.format,
        streams: done.files.map { f in
          StreamFile(
            title: fileTitle(f.name), url: f.url, filename: f.name,
            size: f.size > 0 ? f.size : nil)
        }
      )
    }

    if apiKey.isEmpty {
      throw APIError.http(0, "Add your TorBox API key first (Settings → Connection).")
    }
    let r = try await TorBox.resolveStreams(apiKey, item, instantOnly: instantOnly, forceAdd: false)
    return StreamInfo(
      ready: r.ready, instantBlocked: r.instantBlocked,
      status: r.status.isEmpty ? (r.ready ? "ok" : "preparing") : r.status,
      title: prettyName(item.name), format: item.format,
      streams: r.files // engine.js maps filename→title verbatim for torrents
    )
  }

  /// engine.js line 231: chapter titles drop the extension and underscores.
  static func fileTitle(_ name: String) -> String {
    (try! RX("\\.[a-z0-9]+$", [.caseInsensitive])).replace(name) { _, _ in "" }
      .replacingOccurrences(of: "_", with: " ")
  }
}
