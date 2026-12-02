// Player.swift — the bottom player bar's engine: AVPlayer over the resolved
// stream URLs (no downloads on the Mac). Progress checkpointing every ~10s
// mirrors library.js checkpointAudiobookProgress (position/duration/
// trackIndex/lastPlayed, finished on the last file's end).
import AVFoundation
import Foundation
import Observation

@MainActor
@Observable
public final class PlayerModel {
  public static let shared = PlayerModel()

  let av = AVPlayer()
  public var bookId: String?
  public var title = ""
  public var author: String?
  public var poster: String?
  public var streams: [StreamFile] = []
  public var trackIndex = 0
  public var isPlaying = false
  public var position = 0.0
  public var duration = 0.0
  public var speed = 1.0
  public var loading = false
  /// Set while the user drags the slider so the ticker stops fighting them.
  public var isScrubbing = false

  private weak var store: LibraryStore?
  private var ticker: Any?
  private var endObs: NSObjectProtocol?
  private var statusObs: NSKeyValueObservation?
  private var lastSavedAt = Date.distantPast
  /// Seek pending until the item is readyToPlay (a seek issued while the
  /// first segment still loads can be dropped by AVPlayer's queuing policy).
  private var pendingSeekTo: Double?

  /// AVPlayer picks the decoder from the URL extension or the HTTP MIME
  /// type. TorBox requestdl links have neither ("…/dld/<uuid>?token=…",
  /// application/octet-stream), and AVFoundation then dies with -11828
  /// "This media format is not supported" — pass the container explicitly.
  /// (Android's player sniffs the bytes, which is why the phone never hit it.)
  static func mime(for filename: String) -> String? {
    switch (filename as NSString).pathExtension.lowercased() {
    case "mp3": return "audio/mpeg"
    case "m4a", "m4b", "m4p", "mp4", "alac": return "audio/mp4"
    case "aac": return "audio/aac"
    case "flac": return "audio/flac"
    case "wav": return "audio/wav"
    case "aif", "aiff": return "audio/aiff"
    default: return nil // ogg/opus/wma/ape: AVFoundation can't decode these anyway
    }
  }

  private init() {
    ticker = av.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.5, preferredTimescale: 600),
                                        queue: .main) { [weak self] _ in
      Task { @MainActor in self?.tick() }
    }
  }

  private func tick() {
    // Never checkpoint or re-time a dead/not-yet-loaded item: an item that
    // failed keeps currentTime at 0 and would scribble position 0 over the
    // synced progress (the "restarted my book" bug on sync).
    guard let item = av.currentItem, item.status == .readyToPlay else { return }
    if !isScrubbing { position = CMTimeGetSeconds(av.currentTime()) }
    let d = CMTimeGetSeconds(item.duration)
    if d.isFinite && d > 0 { duration = d }
    if isPlaying && Date().timeIntervalSince(lastSavedAt) >= 10 { saveProgress() }
  }

  /// Start playing a resolved book. Restores the saved track/position like
  /// the phone's PlaybackSession (progress.position + trackIndex).
  public func start(entry: JSONDict, info: StreamInfo, store: LibraryStore) {
    let newId = asStr(entry["id"])
    if bookId != nil && bookId != newId { saveProgress() } // flush previous book
    self.store = store
    bookId = newId
    title = info.title.isEmpty ? (asStr(entry["title"]) ?? "") : info.title
    author = asStr(entry["author"])
    poster = asStr(entry["poster"])
    streams = info.streams
    let progress = asDict(entry["progress"]) ?? [:]
    let savedTrack = Int(asNum(progress["trackIndex"]) ?? 0)
    trackIndex = min(max(0, savedTrack), streams.count - 1)
    speed = asNum(progress["rate"]) ?? Settings.shared.speed
    let startPos = (asNum(progress["position"]) ?? 0)
    loadTrack(index: trackIndex, startAt: savedTrack == trackIndex ? startPos : 0, autoplay: true)
  }

  private func loadTrack(index: Int, startAt: Double, autoplay: Bool) {
    guard index < streams.count, let url = URL(string: streams[index].url) else { return }
    trackIndex = index
    var opts: [String: Any] = [:]
    if let m = Self.mime(for: streams[index].filename) { opts[AVURLAssetOverrideMIMETypeKey] = m }
    let item = AVPlayerItem(asset: AVURLAsset(url: url, options: opts))
    item.audioTimePitchAlgorithm = .timeDomain // keep speech natural at 0.8–2×
    loading = true
    pendingSeekTo = startAt > 0 ? startAt : nil
    statusObs = item.observe(\.status) { [weak self] it, _ in
      Task { @MainActor in
        guard let self, it === self.av.currentItem else { return }
        switch it.status {
        case .readyToPlay:
          self.loading = false
          let d = CMTimeGetSeconds(it.duration)
          if d.isFinite, d > 0 { self.duration = d }
          if let p = self.pendingSeekTo {
            self.pendingSeekTo = nil
            self.av.seek(to: CMTime(seconds: p, preferredTimescale: 600)) { _ in }
          }
        case .failed:
          self.loading = false
          self.pendingSeekTo = nil
          self.isPlaying = false
          self.av.pause()
          self.store?.lastError = "Couldn't play “\(self.title)”: \(it.error?.localizedDescription ?? "unknown error")"
        default:
          break
        }
      }
    }
    if let endObs { NotificationCenter.default.removeObserver(endObs) }
    endObs = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main
    ) { [weak self] _ in
      Task { @MainActor in self?.trackEnded() }
    }
    av.replaceCurrentItem(with: item)
    position = startAt
    duration = 0
    av.defaultRate = Float(speed)
    if autoplay {
      isPlaying = true
      av.play()
      av.rate = Float(speed)
    } else {
      isPlaying = false
      av.pause()
    }
  }

  private func trackEnded() {
    if trackIndex + 1 < streams.count {
      loadTrack(index: trackIndex + 1, startAt: 0, autoplay: true)
      saveProgress()
    } else {
      // Finished the book: position kept, finished flipped (library.js
      // setFinished keeps the position).
      saveProgress(finished: true)
      isPlaying = false
      av.pause()
    }
  }

  // MARK: transport controls

  public func toggle() { isPlaying ? pause() : play() }

  public func play() {
    guard !streams.isEmpty else { return }
    isPlaying = true
    av.play()
    av.rate = Float(speed)
  }

  public func pause() {
    isPlaying = false
    av.pause()
    saveProgress()
  }

  public func skip(_ seconds: TimeInterval) {
    seek(to: max(0, min(position + seconds, duration > 0 ? duration : position + seconds)))
  }

  public func seek(to t: Double) {
    position = t
    av.seek(to: CMTime(seconds: t, preferredTimescale: 600))
  }

  public func setSpeed(_ s: Double) {
    speed = s
    if isPlaying { av.rate = Float(s) }
    if var entry = bookId.flatMap({ store?.entry($0) }), var progress = asDict(entry["progress"]) {
      progress["rate"] = s
      entry["progress"] = progress
      store?.upsert(entry)
    }
  }

  public func close() {
    saveProgress()
    av.pause()
    statusObs?.invalidate()
    statusObs = nil
    pendingSeekTo = nil
    av.replaceCurrentItem(with: nil)
    isPlaying = false
    loading = false
    bookId = nil
    streams = []
    title = ""
  }

  /// Checkpoint into the library — position/duration/trackIndex/lastPlayed
  /// (+finished at the end). No-ops when the book isn't in the library
  /// (library.js `if (!lib[id]) return`).
  public func saveProgress(finished: Bool? = nil) {
    defer { lastSavedAt = Date() }
    guard let id = bookId else { return }
    store?.checkpoint(id: id, position: position, duration: duration, trackIndex: trackIndex, finished: finished)
  }
}
