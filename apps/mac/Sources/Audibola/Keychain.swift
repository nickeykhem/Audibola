// Keychain.swift — secrets storage replacing expo-secure-store: TorBox key and
// the sync secret live here, never in UserDefaults and never in the synced
// backup doc (backup.js never carried the TorBox key).
//
// Backed by an on-disk JSON file (keys.json, 0600) under Application Support
// so an UNBUNDLED `swift build` binary and the .app bundle read the SAME
// values — no per-identity keychain "always allow" prompt on every rebuild.
// It adopts pre-existing macOS keychain items on first launch (one last
// prompt per item, if the driver asks), then never touches the keychain for
// reads again; writes mirror into it best-effort.
import Foundation
import Security

enum Keychain {
  static let service = "com.audibola.mac"

  // Accounts written under the old keychain-only scheme.
  private static let adoptAccounts = ["bustaudio_solo_torbox_key", "bustaudio_sync_secret"]

  private static let fileURL: URL = {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    let dir = base.appendingPathComponent("Audibola", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent("keys.json")
  }()

  private static var cache: [String: String]?

  private static func load() -> [String: String] {
    if let cache { return cache }
    var map: [String: String] = [:]
    if let data = try? Data(contentsOf: fileURL),
       let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String] {
      map = obj
    } else {
      // First run: adopt any existing keychain entries, then persist to file.
      for acct in adoptAccounts where map[acct] == nil {
        if let v = keychainGet(acct) { map[acct] = v }
      }
      if !map.isEmpty { persist(map) }
    }
    cache = map
    return map
  }

  private static func persist(_ map: [String: String]) {
    cache = map
    let data = (try? JSONSerialization.data(withJSONObject: map, options: [.sortedKeys])) ?? Data()
    try? data.write(to: fileURL, options: .atomic)
    try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
  }

  static func get(_ account: String) -> String? {
    let v = load()[account]
    return (v?.isEmpty == false) ? v : nil
  }

  static func set(_ value: String, for account: String) {
    var map = load()
    if value.isEmpty { map.removeValue(forKey: account) } else { map[account] = value }
    persist(map)
    // Keep the keychain in sync (best-effort) in case the file is wiped.
    keychainSet(value, for: account)
  }

  static func delete(_ account: String) {
    var map = load()
    map.removeValue(forKey: account)
    persist(map)
    keychainDelete(account)
  }

  // MARK: legacy keychain helpers (first-run adoption + mirror writes only)

  private static func query(_ account: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword,
     kSecAttrService as String: service,
     kSecAttrAccount as String: account]
  }

  private static func keychainGet(_ account: String) -> String? {
    var q = query(account)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: AnyObject?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess,
          let data = out as? Data else { return nil }
    let s = String(decoding: data, as: UTF8.self)
    return s.isEmpty ? nil : s
  }

  private static func keychainSet(_ value: String, for account: String) {
    keychainDelete(account)
    guard !value.isEmpty else { return }
    var q = query(account)
    q[kSecValueData as String] = Data(value.utf8)
    SecItemAdd(q as CFDictionary, nil)
  }

  private static func keychainDelete(_ account: String) {
    SecItemDelete(query(account) as CFDictionary)
  }
}
