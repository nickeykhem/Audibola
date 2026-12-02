// Settings.swift — user-visible settings. Secrets (TorBox key, sync secret)
// live in the Keychain (Keychain.swift, replacing expo-secure-store); the
// rest in UserDefaults (replacing AsyncStorage). Defaults mirror
// src/solo/settings.js: DEFAULT_GR_USER = "41427358", shelf "to-read".
import Foundation

@MainActor
public final class Settings {
  public static let shared = Settings()

  private let d = UserDefaults.standard
  private let kGrUser = "audibola.grUser"
  private let kGrShelf = "audibola.grShelf"
  private let kInstantOnly = "audibola.instantOnly"
  private let kSpeed = "audibola.speed"
  private let kAutoSync = "audibola.syncAtLaunch"
  private let kLastSyncAt = "audibola.lastSyncAt"

  // Keychain accounts — same logical names as the RN storage keys.
  public static let torboxKeyAccount = "bustaudio_solo_torbox_key"
  public static let syncSecretAccount = "bustaudio_sync_secret"

  public var torboxKey: String {
    get { Keychain.get(Self.torboxKeyAccount) ?? "" }
    set { Keychain.set(newValue.trimmingCharacters(in: .whitespaces), for: Self.torboxKeyAccount) }
  }
  public var syncSecret: String {
    get { Keychain.get(Self.syncSecretAccount) ?? "" }
    set { Keychain.set(newValue.trimmingCharacters(in: .whitespaces), for: Self.syncSecretAccount) }
  }
  public var grUser: String {
    get { d.string(forKey: kGrUser) ?? "41427358" }
    set { d.set(newValue, forKey: kGrUser) }
  }
  public var grShelf: String {
    get { d.string(forKey: kGrShelf) ?? "to-read" }
    set { d.set(newValue, forKey: kGrShelf) }
  }
  /// src/solo/settings.js instantOnly — search results only TorBox-cached
  /// torrents (archive rows are always instant, so they survive it).
  public var instantOnly: Bool {
    get { d.bool(forKey: kInstantOnly) }
    set { d.set(newValue, forKey: kInstantOnly) }
  }
  /// Global default playback speed (settings.js DEFAULTS.speed = 1).
  public var speed: Double {
    get { d.object(forKey: kSpeed) == nil ? 1 : d.double(forKey: kSpeed) }
    set { d.set(newValue, forKey: kSpeed) }
  }
  /// sync.js OPTS_KEY.atLaunch — fire-and-forget sync on app launch.
  public var autoSyncAtLaunch: Bool {
    get { d.bool(forKey: kAutoSync) }
    set { d.set(newValue, forKey: kAutoSync) }
  }
  public var lastSyncAt: Int64 {
    get { d.object(forKey: kLastSyncAt) == nil ? 0 : d.int64(forKey: kLastSyncAt) }
    set { d.set(newValue, forKey: kLastSyncAt) }
  }
}
