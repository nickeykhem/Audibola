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
  private var lastSavedAt = Date.distantPast

  private init() {
    ticker = av.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.5, preferredTimescale: 600),
                                        queue: .main) { [weak self] _ in
      Task { @MainActor in self?.tick() }
    }
  }

  private func tick() {
    guard let item = av.currentItem else { return }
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
    let item = AVPlayerItem(url: url)
    if let endObs { NotificationCenter.default.removeObserver(endObs) }
    endObs = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main
    ) { [weak self] _ in
      Task { @MainActor in self?.trackEnded() }
    }
    av.replaceCurrentItem(with: item)
    position = startAt
    duration = 0
    if autoplay {
      isPlaying = true
      av.seek(to: CMTime(seconds: startAt, preferredTimescale: 600)) { _ in }
      av.play()
      av.rate = Float(speed)
    } else {
      isPlaying = false
      av.pause()
      av.seek(to: CMTime(seconds: startAt, preferredTimescale: 600)) { _ in }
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
    av.replaceCurrentItem(with: nil)
    isPlaying = false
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
