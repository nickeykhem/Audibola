// Keychain.swift — tiny KeychainServices wrapper replacing expo-secure-store
// (RN) for secrets: TorBox key and the sync secret live here, never in
// UserDefaults and never in the synced backup doc (backup.js never carried
// the TorBox key).
import Foundation
import Security

enum Keychain {
  static let service = "com.audibola.mac"

  private static func query(_ account: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword,
     kSecAttrService as String: service,
     kSecAttrAccount as String: account]
  }

  static func get(_ account: String) -> String? {
    var q = query(account)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: AnyObject?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess,
          let data = out as? Data else { return nil }
    let s = String(decoding: data, as: UTF8.self)
    return s.isEmpty ? nil : s
  }

  static func set(_ value: String, for account: String) {
    delete(account)
    guard !value.isEmpty else { return }
    var q = query(account)
    q[kSecValueData as String] = Data(value.utf8)
    SecItemAdd(q as CFDictionary, nil)
  }

  static func delete(_ account: String) {
    SecItemDelete(query(account) as CFDictionary)
  }
}
