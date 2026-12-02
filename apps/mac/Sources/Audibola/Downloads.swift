// Downloads.swift — "download from TorBox" like the phone's downloads.js:
// resolve the requestdl stream URLs, then fetch every part into
// ~/Library/Application Support/Audibola/downloads/<hash>/ so the book
// plays fully offline. The phone persists jobs across kills; the Mac keeps
// jobs in memory but the FILES (and a .complete marker) survive restarts.
import AppKit
import CryptoKit
import Foundation
import Observation

@MainActor
@Observable
public final class DownloadsModel {
  public static let shared = DownloadsModel()

  public struct Job: Identifiable {
    public let id: String          // book id
    public var title: String
    public var doneFiles = 0
    public var totalFiles = 1
    public var currentFrac = 0.0   // 0…1 of the CURRENT file
    public var error: String?
    public var frac: Double { min(1, (Double(doneFiles) + currentFrac) / Double(max(1, totalFiles))) }
  }

  /// Active + failed jobs (successful ones move to `downloadedIds`).
  public var jobs: [String: Job] = [:]
  /// Book ids fully downloaded (rebuilt from .complete markers at launch).
  public var downloadedIds: Set<String> = []

  public static var dir: URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    let dir = base.appendingPathComponent("Audibola/downloads", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private var session: URLSession!
  private var inFlight: Set<String> = []

  private init() {
    let bridge = DownloadsBridge.shared
    session = URLSession(configuration: .default, delegate: bridge, delegateQueue: nil)
    // Rebuild the downloaded set from .complete markers.
    let items = (try? FileManager.default.contentsOfDirectory(at: Self.dir, includingPropertiesForKeys: nil)) ?? []
    for d in items where FileManager.default.fileExists(atPath: d.appendingPathComponent(".complete").path) {
      downloadedIds.insert(d.lastPathComponent)
    }
  }

  public func isDownloaded(_ id: String) -> Bool { downloadedIds.contains(id) }
  public func isDownloading(_ id: String) -> Bool { inFlight.contains(id) }

  /// Dock tile badge showing aggregate download % while anything is fetching.
  private func updateBadge() {
    guard !inFlight.isEmpty else {
      if NSApp.dockTile.badgeLabel != nil { NSApp.dockTile.badgeLabel = nil }
      return
    }
    var sum = 0.0
    for i in inFlight { sum += jobs[i]?.frac ?? 0 }
    let pct = Int((sum / Double(inFlight.count)) * 100)
    NSApp.dockTile.badgeLabel = "\(min(99, max(1, pct)))"
  }

  /// Stable short folder name for a book id (ids carry ':' and base64 junk).
  private func bookDir(_ id: String) -> URL {
    let digest = SHA256.hash(data: Data(id.utf8))
    let hex = digest.map { String(format: "%02x", $0) }.joined()
    return Self.dir.appendingPathComponent(String(hex.prefix(12)), isDirectory: true)
  }

  /// Local StreamInfo when the book is fully downloaded — play() uses these
  /// file:// URLs instead of hitting TorBox again (offline playback).
  public func localStreamInfo(for id: String, title: String) -> StreamInfo? {
    guard isDownloaded(id) else { return nil }
    let dir = bookDir(id)
    let exts = ["mp3", "m4b", "m4a", "m4p", "mp4", "aac", "flac", "ogg", "opus", "wav", "wma", "alac", "aiff", "ape"]
    let files = ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [])
      .filter { exts.contains($0.pathExtension.lowercased()) }
      .sorted { naturalNameCompare($0.lastPathComponent, $1.lastPathComponent) }
    guard !files.isEmpty else { return nil }
    let streams = files.map { f in
      var size: Int64?
      if let v = try? f.resourceValues(forKeys: [.fileSizeKey]), let n = v.fileSize { size = Int64(n) }
      return StreamFile(title: f.deletingPathExtension().lastPathComponent,
                        url: f.absoluteString, filename: f.lastPathComponent, size: size)
    }
    return StreamInfo(ready: true, instantBlocked: false, status: "ok",
                      title: title, format: nil, streams: streams)
  }

  /// Queue a book: resolve happened by the caller (Engine.getStreams), we
  /// just fetch parts sequentially like the phone's background downloader.
  public func download(id: String, title: String, streams: [StreamFile]) async {
    guard !isDownloading(id), !isDownloaded(id) else { return }
    inFlight.insert(id)
    updateBadge()
    defer { inFlight.remove(id); updateBadge() }
    var job = Job(id: id, title: title, totalFiles: max(1, streams.count))
    jobs[id] = job
    let dir = bookDir(id)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    // Drop a stale marker; write it back only on full success.
    try? FileManager.default.removeItem(at: dir.appendingPathComponent(".complete"))

    var ok = true
    for (i, f) in streams.enumerated() {
      guard let url = URL(string: f.url) else { ok = false; job.error = "Bad stream URL"; break }
      let dest = dir.appendingPathComponent(f.filename)
      do {
        try await downloadFile(session: session, owner: id, from: url, to: dest,
                               onProgress: { [weak self] frac in
                                 Task { @MainActor in
                                   self?.jobs[id]?.currentFrac = frac
                                   self?.updateBadge()
                                 }
                               })
        job.doneFiles = i + 1
        job.currentFrac = 0
        jobs[id] = job
      } catch {
        ok = false
        job.error = error.localizedDescription
        jobs[id] = job
        break
      }
    }
    if ok {
      FileManager.default.createFile(atPath: dir.appendingPathComponent(".complete").path, contents: nil)
      downloadedIds.insert(id)
      jobs.removeValue(forKey: id)
    } // failed jobs stay listed (Downloads tab offers Retry/Remove)
  }

  public func cancel(_ id: String) {
    DownloadsBridge.shared.cancelOwner(id)
    jobs[id]?.error = "Cancelled"
  }

  public func retry(_ id: String, title: String) async {
    guard jobs[id]?.error != nil else { return }
    jobs.removeValue(forKey: id)
    // Re-resolve fresh requestdl links (tokens are short-lived).
    if let info = try? await Engine.getStreams(id, apiKey: Settings.shared.torboxKey,
                                               instantOnly: false) {
      await download(id: id, title: title, streams: info.streams)
    }
  }

  public func remove(_ id: String) {
    DownloadsBridge.shared.cancelOwner(id)
    try? FileManager.default.removeItem(at: bookDir(id))
    downloadedIds.remove(id)
    jobs.removeValue(forKey: id)
  }
}

// MARK: - URLSession download with per-file progress

private func downloadFile(session: URLSession, owner: String, from url: URL, to dest: URL,
                          onProgress: @escaping @Sendable (Double) -> Void) async throws {
  _ = try await withCheckedThrowingContinuation { (cont: CheckedContinuation<URL, Error>) in
    let task = session.downloadTask(with: url)
    DownloadsBridge.shared.attach(task.taskIdentifier, owner: owner, task: task, cont: cont, dest: dest, onProgress: onProgress)
    task.resume()
  }
}

/// One bridge object handles all delegate callbacks off the main actor.
/// didFinishDownloadingTo only MOVES the file and records the outcome; the
/// continuation is resumed exactly once in didCompleteWithError (order is
/// guaranteed: finish-download → complete-with-error by URLSession).
private final class DownloadsBridge: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  static let shared = DownloadsBridge()

  private struct Pending {
    let owner: String
    let task: URLSessionDownloadTask
    let cont: CheckedContinuation<URL, Error>
    let dest: URL
    let onProgress: @Sendable (Double) -> Void
    var moveError: Error?
  }
  private var pending: [Int: Pending] = [:]
  private var lock = NSLock()

  func attach(_ taskId: Int, owner: String, task: URLSessionDownloadTask,
              cont: CheckedContinuation<URL, Error>,
              dest: URL, onProgress: @escaping @Sendable (Double) -> Void) {
    lock.lock()
    pending[taskId] = Pending(owner: owner, task: task, cont: cont, dest: dest, onProgress: onProgress)
    lock.unlock()
  }

  func cancelOwner(_ id: String) {
    lock.lock()
    let tasks = pending.values.filter { $0.owner == id }.map(\.task)
    lock.unlock()
    tasks.forEach { $0.cancel() }
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                  didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                  totalBytesExpectedToWrite: Int64) {
    guard totalBytesExpectedToWrite > 0 else { return }
    let frac = Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)
    lock.lock(); let p = pending[downloadTask.taskIdentifier]; lock.unlock()
    p?.onProgress(min(1, frac))
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                  didFinishDownloadingTo location: URL) {
    lock.lock()
    guard var p = pending[downloadTask.taskIdentifier] else { lock.unlock(); return }
    let fm = FileManager.default
    try? fm.removeItem(at: p.dest)
    do { try fm.moveItem(at: location, to: p.dest) }
    catch { p.moveError = error }
    pending[downloadTask.taskIdentifier] = p
    lock.unlock()
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (Error)?) {
    let id = task.taskIdentifier
    lock.lock(); let p = pending.removeValue(forKey: id); lock.unlock()
    guard let p else { return }
    if let error { p.cont.resume(throwing: error) }
    else if let me = p.moveError { p.cont.resume(throwing: me) }
    else { p.cont.resume(returning: p.dest) }
  }
}
