// SyncClient.swift — port of src/sync.js. ONE shared JSON doc per sync
// secret on the Netlify function. Sequence mirrored EXACTLY from syncNow():
// GET remote → restoreBackup(doc, applySettings:false) into local (which
// persists) → buildBackup() of the merged local → PUT it back → store
// lastSyncAt → compute "downloaded elsewhere".
import Foundation

public struct SyncResult {
  public var added: Int
  public var updated: Int
  public var at: Int64
  public var elsewhere: Int
}

enum SyncClient {
  static let syncURL = "https://audibola-sync.netlify.app/.netlify/functions/sync"
  private static let elsewhereKey = "bustaudio_elsewhere" // sync.js ELSEWHERE_KEY

  @MainActor
  static func syncNow(store: LibraryStore) async throws -> SyncResult {
    let settings = Settings.shared
    let secret = settings.syncSecret
    if secret.count < 8 {
      throw APIError.http(0, "Set a sync secret first — Settings → Sync (8+ characters, the same phrase on every device).")
    }

    // 1. GET the shared doc.
    var get = URLRequest(url: URL(string: syncURL)!)
    get.setValue(secret, forHTTPHeaderField: "x-sync-secret")
    let (getData, getResp): (Data, URLResponse)
    do {
      (getData, getResp) = try await httpClient.data(for: get)
    } catch {
      throw APIError.http(0, "Couldn't reach the sync service — check the connection.")
    }
    let getCode = (getResp as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(getCode) else {
      throw APIError.http(getCode, "The sync service said: HTTP \(getCode).")
    }

    var added = 0
    var updated = 0
    var remoteDownloads: [String] = []
    let remote = (try? JSONSerialization.jsonObject(with: getData)) as? JSONDict
    if let doc = remote.flatMap({ asDict($0["doc"]) }) {
      // 2. Merge the remote doc into local (applySettings:false, sync.js).
      let r = try store.restore(doc: doc, applySettings: false)
      added = r.added
      updated = r.updated
      remoteDownloads = (asArray(doc["downloads"]) ?? []).compactMap(asStr)
    }

    // 3. PUT the MERGED local doc back (buildBackup reads post-merge state,
    // exactly like sync.js building `mine` after restoreBackup).
    let mine = store.buildBackup()
    var put = URLRequest(url: URL(string: syncURL)!)
    put.httpMethod = "PUT"
    put.setValue("application/json", forHTTPHeaderField: "content-type")
    put.setValue(secret, forHTTPHeaderField: "x-sync-secret")
    put.httpBody = Data(mine.utf8)
    let (_, putResp) = try await httpClient.data(for: put)
    let putCode = (putResp as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(putCode) else {
      throw APIError.http(putCode, "The sync service rejected the upload (HTTP \(putCode)).")
    }

    let at = jsNow()
    settings.lastSyncAt = at

    // 4. "Downloaded elsewhere": remote downloads hint + the TorBox account
    // ledger (sync.js loadAccountHashes — best-effort, never fatal).
    var accountHashes = Set<String>()
    let key = settings.torboxKey
    if !key.isEmpty {
      accountHashes = (try? await TorBox.listAccountHashes(key)) ?? []
    }
    var elsewhere: [String] = []
    for id in store.library.keys {
      guard let entry = store.library[id] else { continue }
      if (entry["downloaded"] as? Bool) == true { continue }
      if remoteDownloads.contains(id) { elsewhere.append(id); continue }
      if let d = ItemId.decode(id), let h = d.infohash, accountHashes.contains(h.lowercased()) {
        elsewhere.append(id)
      }
    }
    if !elsewhere.isEmpty {
      let known = Set((UserDefaults.standard.stringArray(forKey: elsewhereKey) ?? []) + elsewhere)
      UserDefaults.standard.set(Array(known), forKey: elsewhereKey)
    }
    // opts.autoDownload + fetchElsewhere are phone-only (no local files on
    // the Mac — it streams), so there's nothing further to do.
    return SyncResult(added: added, updated: updated, at: at, elsewhere: elsewhere.count)
  }
}
