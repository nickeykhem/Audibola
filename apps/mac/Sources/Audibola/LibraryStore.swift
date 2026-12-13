// LibraryStore.swift — the app's brain: local library JSON at
// ~/Library/Application Support/Audibola/library.json (the Mac replacement
// for AsyncStorage's single "bustaudio_library" blob). Entry shape and the
// checkpoint semantics follow src/library.js.
import Foundation
import Observation
import SwiftUI

@MainActor
@Observable
public final class LibraryStore {
  public static let shared = LibraryStore()

  public var library: [String: JSONDict] = [:]
  /// User-facing transient errors (alerts). Mirrors the RN toast/error cards.
  public var lastError: String?
  /// Navigation path of the detail column (book zoom detail stack).
  var path: [BookRef] = []
  /// Selected sidebar tab (lives here so toolbar/Deep actions can switch it).
  var tab: Tab = .library
  /// Reader overlay (ebook page view) over the main window.
  var readerOpen = false
  /// Bumped when an imported ebook should replace what the reader shows.
  var readerReload = 0

  /// ⌘R: toggle the reader for whatever is playing.
  func toggleReader() {
    if PlayerModel.shared.bookId == nil {
      lastError = "Play a book first — then ⌘R reads along with you."
      readerOpen = false
      return
    }
    readerOpen.toggle()
  }

  private init() {}

  static var fileURL: URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    let dir = base.appendingPathComponent("Audibola", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent("library.json")
  }

  // MARK: load/save (getLibrary/setLibrary in library.js)

  public func load() {
    guard let data = try? Data(contentsOf: Self.fileURL),
          let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: JSONDict] else {
      library = [:]
      return
    }
    library = obj
  }

  public func save() {
    guard let data = try? JSONSerialization.data(withJSONObject: library, options: [.sortedKeys]) else { return }
    try? data.write(to: Self.fileURL)
  }

  // MARK: listing

  /// Library grid order: progress.lastPlayed desc (spec; phone's
  /// continueListening sorts the same way, library.js inProgress).
  public struct BookSummary: Identifiable, Equatable {
    public var id: String
    public var title: String
    public var author: String?
    public var poster: String?
    public var format: String?
    public var position: Double
    public var duration: Double
    public var lastPlayed: Int64
    public var finished: Bool
    public var trackIndex: Int
  }

  public func summaries() -> [BookSummary] {
    library.values.compactMap { b -> BookSummary? in
      guard let id = asStr(b["id"]), !id.isEmpty, asStr(b["type"]) != "comic" else { return nil }
      let p = asDict(b["progress"]) ?? [:]
      return BookSummary(
        id: id,
        title: asStr(b["title"]) ?? id,
        author: asStr(b["author"]),
        poster: asStr(b["poster"]),
        format: asStr(b["format"]),
        position: asNum(p["position"]) ?? 0,
        duration: asNum(p["duration"]) ?? 0,
        lastPlayed: asInt(p["lastPlayed"]) ?? 0,
        finished: (p["finished"] as? Bool) ?? false,
        trackIndex: Int(asNum(p["trackIndex"]) ?? 0)
      )
    }
    .sorted { a, b in
      if a.lastPlayed != b.lastPlayed { return a.lastPlayed > b.lastPlayed }
      return a.title.localizedCaseInsensitiveCompare(b.title) == .orderedAscending
    }
  }

  // MARK: mutation (upsertBook / checkpointAudiobookProgress in library.js)

  public func upsert(_ entry: JSONDict) {
    guard let id = asStr(entry["id"]), !id.isEmpty else { return }
    var merged = library[id] ?? [:]
    for (k, v) in entry { merged[k] = v }
    library[id] = merged
    save()
  }

  /// Ensure a playable entry exists so checkpoints have a home (the phone
  /// does the same when playback starts for a freshly found book).
  public func ensureEntry(id: String, title: String, author: String?, poster: String?, format: String?) {
    if library[id] == nil {
      var entry: JSONDict = ["id": id, "title": title, "files": [Any]()]
      if let author { entry["author"] = author }
      if let poster { entry["poster"] = poster }
      if let format { entry["format"] = format }
      upsert(entry)
    }
  }

  /// checkpointAudiobookProgress in library.js: merge into progress, learn
  /// part durations, stamp lastPlayed = now.
  public func checkpoint(id: String, position: Double, duration: Double, trackIndex: Int, finished: Bool? = nil) {
    guard var entry = library[id] else { return }
    let previous = asDict(entry["progress"]) ?? [:]
    var progress = previous
    progress["position"] = position
    progress["trackIndex"] = trackIndex
    // Phone's checkpoint writes progress.duration too — the library grid
    // reads p["duration"] for the thin progress bar.
    if duration.isFinite, duration > 0 { progress["duration"] = duration }
    var durations: [Any] = asArray(previous["trackDurations"]) ?? []
    if trackIndex >= 0, trackIndex < 10000, duration.isFinite, duration > 0 {
      while durations.count < trackIndex { durations.append(NSNull()) }
      if durations.count == trackIndex { durations.append(duration) }
      else { durations[trackIndex] = duration }
    }
    if !durations.isEmpty { progress["trackDurations"] = durations }
    if let finished { progress["finished"] = finished }
    progress["lastPlayed"] = Double(jsNow())
    entry["progress"] = progress
    library[id] = entry
    save()
  }

  public func removeBook(_ id: String) {
    library.removeValue(forKey: id)
    save()
  }

  public func entry(_ id: String) -> JSONDict? { library[id] }

  // MARK: backup surface (backup.js)

  public func buildBackup() -> String {
    var settings: [(String, JValue)] = []
    // Only DEFAULTS keys the Mac defines are picked (Settings.swift).
    settings.append(("speed", .number(Settings.shared.speed)))
    settings.append(("instantOnly", .bool(Settings.shared.instantOnly)))
    return Backup.build(lib: library, settings: settings, now: jsNow())
  }

  public func restore(doc: JSONDict, applySettings: Bool) throws -> (added: Int, updated: Int) {
    let r = try Backup.restore(doc: doc, into: &library, applySettings: applySettings)
    save()
    return r
  }

  // MARK: drag & drop (magnet links / audio files onto the window)

  /// Handles URLs dropped on the window: magnet links become TorBox library
  /// entries, local audio files are registered under a `local:` id and both
  /// start playing. Returns false for unsupported payloads.
  @discardableResult
  public func handleDrop(_ urls: [URL]) -> Bool {
    let audioExts: Set<String> = ["mp3", "m4a", "m4b", "m4p", "mp4", "aac", "alac",
                                  "flac", "wav", "aiff", "aif", "ogg", "opus"]
    let ebookExts: Set<String> = ["epub", "txt", "pdf", "mobi", "azw3", "fb2"]
    // Ebook drop: import for the book being listened to (never plays).
    if let book = PlayerModel.shared.bookId,
       let drop = urls.first(where: { $0.isFileURL && ebookExts.contains($0.pathExtension.lowercased()) }),
       !urls.contains(where: { audioExts.contains($0.pathExtension.lowercased()) }) {
      if EbookLibrary.shared.importFile(drop, for: book) != nil {
        if readerOpen { readerReload += 1 }
        return true
      }
      lastError = "Couldn't import \(drop.lastPathComponent)."
      return false
    }
    var lastID: String?
    for url in urls {
      if url.isFileURL, audioExts.contains(url.pathExtension.lowercased()),
         FileManager.default.fileExists(atPath: url.path) {
        let id = "local:" + url.lastPathComponent
        ensureEntry(id: id, title: url.deletingPathExtension().lastPathComponent,
                    author: nil, poster: nil, format: nil)
        if var e = library[id], e["file"] as? String != url.path {
          e["file"] = url.path
          library[id] = e
          save()
        }
        lastID = id
      } else if url.scheme == "magnet" || url.absoluteString.hasPrefix("magnet:") {
        let magnet = url.absoluteString
        let id = ItemId.encode(TorrentItem(magnet: magnet))
        // Prefer the magnet's display-name (dn=) like the phone import does.
        let name = URLComponents(url: url, resolvingAgainstBaseURL: false)?
          .queryItems?.first(where: { $0.name == "dn" })?.value
        ensureEntry(id: id, title: name?.isEmpty == false ? name! : "TorBox magnet",
                    author: nil, poster: nil, format: nil)
        lastID = id
      }
    }
    guard let id = lastID else {
      lastError = "Drop a magnet link or an audio file (mp3, m4b, …)."
      return false
    }
    Task { await play(id: id) }
    return true
  }

  // MARK: playback convenience

  /// Resolve and start playback for a library id (engine.js getStreams).
  public func play(id: String) async {
    let p = PlayerModel.shared
    // Re-tapping the loaded book toggles pause/resume instead of resolving
    // the stream from scratch and restarting it (phone player semantics).
    if p.bookId == id && !p.streams.isEmpty { p.toggle(); return }
    if p.loading { return } // one resolution at a time
    guard let e = library[id] else { return }
    // Dropped local audio file: play it in place (no resolution needed).
    if id.hasPrefix("local:") {
      let path = e["file"] as? String
      if let path, FileManager.default.fileExists(atPath: path) {
        let fileURL = URL(fileURLWithPath: path)
        var size: Int64?
        if let v = try? fileURL.resourceValues(forKeys: [.fileSizeKey]), let n = v.fileSize { size = Int64(n) }
        let stream = StreamFile(title: fileURL.deletingPathExtension().lastPathComponent,
                                url: fileURL.absoluteString,
                                filename: fileURL.lastPathComponent, size: size)
        p.start(entry: e,
                info: StreamInfo(ready: true, instantBlocked: false, status: "ok",
                                 title: asStr(e["title"]) ?? "", format: nil, streams: [stream]),
                store: self)
      } else {
        lastError = "Local file not found: \(path ?? "?")"
      }
      return
    }
    // Fully-downloaded books play straight off disk — no TorBox round-trip.
    if let local = DownloadsModel.shared.localStreamInfo(for: id, title: asStr(e["title"]) ?? "") {
      p.start(entry: e, info: local, store: self)
      return
    }
    let settings = Settings.shared
    p.loading = true
    do {
      let info = try await Engine.getStreams(id, apiKey: settings.torboxKey, instantOnly: settings.instantOnly)
      guard info.ready, !info.streams.isEmpty else {
        p.loading = false
        lastError = info.status
        return
      }
      // start() → loadTrack keeps loading=true until the item is readyToPlay.
      p.start(entry: e, info: info, store: self)
    } catch {
      p.loading = false
      lastError = error.localizedDescription
    }
  }

  /// "Download on TorBox" — resolve the stream URLs then fetch to disk.
  public func download(id: String) async {
    guard let e = library[id], !DownloadsModel.shared.isDownloaded(id) else { return }
    let title = asStr(e["title"]) ?? id
    let settings = Settings.shared
    do {
      let info = try await Engine.getStreams(id, apiKey: settings.torboxKey, instantOnly: settings.instantOnly)
      guard info.ready, !info.streams.isEmpty else { lastError = info.status; return }
      await DownloadsModel.shared.download(id: id, title: title, streams: info.streams)
    } catch {
      lastError = error.localizedDescription
    }
  }

  // MARK: launch (sync.js autoSyncOnLaunch)

  public func startup() async {
    load()
    let settings = Settings.shared
    if settings.syncSecret.count >= 8 && settings.autoSyncAtLaunch {
      _ = try? await SyncClient.syncNow(store: self) // fire-and-forget, never alarms
    }
  }
}
