// Views.swift — the four screens + the bottom player bar. Theme is a 1:1 port
// of the phone's src/theme.js (see Theme.swift): violet-black bg, card panels.
import SwiftUI

private let audibolaViolet = Theme.accent

enum Tab: String, CaseIterable, Identifiable {
  case library = "Library"
  case discover = "Discover"
  case search = "Search"
  case settings = "Settings"
  var id: String { rawValue }
  var icon: String {
    switch self {
    case .library: return "books.vertical"
    case .discover: return "sparkles"
    case .search: return "magnifyingglass"
    case .settings: return "gearshape"
    }
  }
}

struct RootView: View {
  @Environment(LibraryStore.self) private var store
  @Environment(PlayerModel.self) private var player
  @State private var tab: Tab? = .library

  var body: some View {
    @Bindable var store = store
    VStack(spacing: 0) {
      // The player bar gets REAL layout space: as a safeAreaInset on
      // NavigationSplitView it overlapped the columns and hid the last grid
      // row / form section under the bar.
      NavigationSplitView {
        List(selection: $tab) {
          ForEach(Tab.allCases) { t in
            Label(t.rawValue, systemImage: t.icon)
              .tag(t)
              .foregroundStyle(tab == t ? Theme.text : Theme.sub)
              .padding(.vertical, 4).padding(.horizontal, 6)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(RoundedRectangle(cornerRadius: 7)
                .fill(tab == t ? audibolaViolet.opacity(0.28) : Color.clear))
              // Kill the system-blue selection bar; we draw our own violet.
              .listRowBackground(Color.clear)
          }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .navigationSplitViewColumnWidth(min: 150, ideal: 175)
      } detail: {
        detail
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(Theme.bg)
          .navigationTitle(tab?.rawValue ?? "Audibola")
          .toolbarBackground(Theme.bg, for: .windowToolbar)
          .frame(minWidth: 640, minHeight: 420)
      }
      if player.bookId != nil { PlayerBar() }
    }
    .tint(audibolaViolet)
    .preferredColorScheme(.dark)
    .alert("Audibola", isPresented: Binding(
      get: { store.lastError != nil },
      set: { if !$0 { store.lastError = nil } })
    ) {
      Button("OK") { store.lastError = nil }
    } message: {
      Text(store.lastError ?? "")
    }
  }

  @ViewBuilder private var detail: some View {
    switch tab {
    case .library: LibraryView()
    case .discover: DiscoverView()
    case .search: SearchView()
    case .settings: SettingsView()
    case nil: LibraryView()
    }
  }
}

// MARK: - Cover cell

/// Square cover like the phone's Cover (src/ui.js — width == height), with
/// the artwork in an OVERLAY so scaledToFill's ideal size can never spill
/// out of the grid column (that overflow was the "books overlap" bug; the
/// contentShape keeps the hit area identical to the visible cover).
struct CoverCell<Content: View>: View {
  var poster: String?
  var corner: CGFloat = 8
  @ViewBuilder var fallback: Content

  var body: some View {
    Rectangle()
      .fill(LinearGradient(colors: Theme.coverGradient,
                           startPoint: .topLeading, endPoint: .bottomTrailing))
      .aspectRatio(1, contentMode: .fit)
      .overlay {
        if let s = poster, let url = URL(string: s) {
          AsyncImage(url: url) { ph in
            if let img = ph.image {
              img.resizable().scaledToFill()
            } else if ph.error != nil {
              fallback
            }
          }
        } else {
          fallback
        }
      }
      .clipShape(RoundedRectangle(cornerRadius: corner))
      .contentShape(RoundedRectangle(cornerRadius: corner))
      .overlay(RoundedRectangle(cornerRadius: corner).stroke(Theme.border, lineWidth: 1))
  }
}

// MARK: - Library

/// Phone-like grid: adaptive square covers, even gutters, top-aligned rows.
private let coverGrid = [GridItem(.adaptive(minimum: 150, maximum: 210), spacing: 16, alignment: .top)]

struct LibraryView: View {
  @Environment(LibraryStore.self) private var store
  @Environment(PlayerModel.self) private var player

  var body: some View {
    let books = store.summaries()
    Group {
      if books.isEmpty {
        ContentUnavailableView("Your library is empty",
                               systemImage: "books.vertical",
                               description: Text("Import books from Discover or add them from Search."))
      } else {
        ScrollView {
          LazyVGrid(columns: coverGrid, alignment: .leading, spacing: 20) {
            ForEach(books) { book in
              let isThis = player.bookId == book.id
              VStack(alignment: .leading, spacing: 6) {
                Button {
                  Task { await store.play(id: book.id) }
                } label: {
                  CoverCell(poster: book.poster) {
                    Image(systemName: "book.closed").font(.largeTitle).foregroundStyle(Theme.sub)
                  }
                  .overlay(alignment: .topTrailing) {
                    if book.finished {
                      Image(systemName: "checkmark.seal.fill")
                        .foregroundStyle(Theme.good).padding(4)
                    }
                  }
                  .overlay {
                    // TorBox resolution takes seconds — show it on the cover.
                    if isThis && player.loading {
                      RoundedRectangle(cornerRadius: 8).fill(.black.opacity(0.55))
                      ProgressView().tint(audibolaViolet)
                    }
                  }
                }
                .buttonStyle(.plain)
                // Title carries the author ("… - Author") like the phone grid,
                // so no separate author line.
                Text(book.title).font(.callout).lineLimit(2, reservesSpace: true)
                  .foregroundStyle(Theme.text)
                  .fixedSize(horizontal: false, vertical: true)
                // Progress slot is always reserved so rows never stagger.
                ProgressView(value: book.duration > 0 ? min(book.position / book.duration, 1) : 0)
                  .controlSize(.mini).tint(audibolaViolet)
                  .opacity(book.duration > 0 && !book.finished ? 1 : 0)
              }
              .frame(maxWidth: .infinity, alignment: .topLeading)
              .cardPanel()
              .contentShape(Rectangle())
              .contextMenu {
                Button("Remove from Library", role: .destructive) {
                  if player.bookId == book.id { player.close() }
                  store.removeBook(book.id)
                }
              }
            }
          }
          .padding(16)
        }
      }
    }
    .onAppear { store.load() }
  }
}

// MARK: - Discover (Goodreads shelf)

struct DiscoverView: View {
  @Environment(LibraryStore.self) private var store
  @State private var rows: [GoodreadsRow] = []
  @State private var busy = false
  @State private var importing: String? // shelf row id currently importing

  var body: some View {
    Group {
      if busy && rows.isEmpty {
        ProgressView().controlSize(.large).tint(audibolaViolet)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if rows.isEmpty {
        ContentUnavailableView("Goodreads shelf is empty",
                               systemImage: "sparkles",
                               description: Text("Set your Goodreads user id in Settings, then reload."))
      } else {
        ScrollView {
          LazyVGrid(columns: coverGrid, alignment: .leading, spacing: 20) {
            ForEach(rows) { row in
              Button {
                Task { await importBook(row) }
              } label: {
                VStack(alignment: .leading, spacing: 6) {
                  CoverCell(poster: row.poster) {
                    VStack(spacing: 4) {
                      Image(systemName: "book.closed").font(.largeTitle).foregroundStyle(Theme.sub)
                      Text(row.title).font(.caption2).multilineTextAlignment(.center).padding(6).lineLimit(4)
                        .foregroundStyle(Theme.text)
                    }
                  }
                  .overlay {
                    if importing == row.id {
                      RoundedRectangle(cornerRadius: 8).fill(.black.opacity(0.55))
                      ProgressView().tint(audibolaViolet)
                    }
                  }
                  Text(row.title).font(.callout).lineLimit(2, reservesSpace: true).foregroundStyle(Theme.text)
                  if !row.author.isEmpty { Text(row.author).font(.caption).foregroundStyle(Theme.sub).lineLimit(1) }
                  // Stars like the phone's shelf rows (Goodreads rating);
                  // slot reserved so rows stay even when some have no stars.
                  Label("\(row.stars ?? 0)", systemImage: "star.fill")
                    .font(.caption2).foregroundStyle((row.stars ?? 0) > 0 ? Theme.warn : .clear)
                    .labelStyle(.titleAndIcon)
                }
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .cardPanel()
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .disabled(importing != nil)
            }
          }
          .padding(16)
        }
      }
    }
    .toolbar {
      Button {
        Task { await load() }
      } label: {
        Image(systemName: busy ? "hourglass" : "arrow.clockwise")
      }
      .disabled(busy)
    }
    .task { if rows.isEmpty { await load() } }
  }

  @MainActor
  private func load() async {
    busy = true
    defer { busy = false }
    do {
      rows = try await Engine.shelf(userId: Settings.shared.grUser, shelf: Settings.shared.grShelf)
    } catch {
      store.lastError = error.localizedDescription
    }
  }

  /// Shelf tap = import: search Archive.org for "<title> <author>" (the phone
  /// runs the same string through its search), take the best playable hit,
  /// add it to the library and start playing it.
  @MainActor
  private func importBook(_ row: GoodreadsRow) async {
    importing = row.id
    defer { importing = nil }
    do {
      let items = try await Engine.search(row.search)
      guard let best = items.first else {
        store.lastError = "Nothing playable found on Archive.org for “\(row.title)”."
        return
      }
      // Same shape as a phone import (importLink → library entry, files: []).
      var entry: JSONDict = ["id": best.id, "title": best.title, "files": [Any]()]
      if let a = best.author ?? (row.author.isEmpty ? nil : row.author) { entry["author"] = a }
      if let p = row.poster { entry["poster"] = p }
      if let f = best.format { entry["format"] = f }
      store.upsert(entry)
      await store.play(id: best.id)
    } catch {
      store.lastError = error.localizedDescription
    }
  }
}

// MARK: - Search (Archive.org)

struct SearchView: View {
  @Environment(LibraryStore.self) private var store
  @Environment(PlayerModel.self) private var player
  @State private var query = ""
  @State private var rows: [SearchRow] = []
  @State private var busy = false
  @State private var searched = false

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Image(systemName: "magnifyingglass").foregroundStyle(Theme.sub)
        TextField("Search audiobooks on Archive.org…", text: $query)
          .textFieldStyle(.plain)
          .font(.body)
          .foregroundStyle(Theme.text)
          .onSubmit { Task { await run() } }
        if busy { ProgressView().controlSize(.small) }
      }
      .padding(10)
      .background(Theme.card)
      .clipShape(RoundedRectangle(cornerRadius: 10))
      .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border, lineWidth: 1))
      .padding([.horizontal, .top], 12)
      if rows.isEmpty {
        ContentUnavailableView(searched ? "Nothing found" : "Search Archive.org",
                               systemImage: "magnifyingglass",
                               description: Text("Results stream directly — no TorBox key needed."))
          .frame(maxHeight: .infinity)
      } else {
        List(rows) { row in
          HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
              Text(row.title).font(.body).lineLimit(1).foregroundStyle(Theme.text)
              HStack(spacing: 6) {
                if let a = row.author { Text(a).foregroundStyle(Theme.sub) }
                Text("•").foregroundStyle(Theme.dim)
                Text(row.sizeText).foregroundStyle(Theme.sub)
                Text("•").foregroundStyle(Theme.dim)
                Text(row.source).foregroundStyle(Theme.sub)
              }
              .font(.caption)
            }
            Spacer()
            if row.cached {
              // ⚡Instant chip — phone's "Instant" pill.
              Label("Instant", systemImage: "bolt.fill")
                .labelStyle(.titleAndIcon)
                .font(.caption).foregroundStyle(Theme.warn)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(Capsule().fill(Theme.warn.opacity(0.14)))
            }
            Button {
              add(row)
            } label: {
              Image(systemName: libraryContains(row.id) ? "checkmark.circle.fill" : "plus.circle")
                .foregroundStyle(libraryContains(row.id) ? Theme.good : audibolaViolet)
            }
            .buttonStyle(.borderless)
            .help(libraryContains(row.id) ? "In Library" : "Add to Library")
            Button {
              Task { await play(row) }
            } label: {
              Image(systemName: player.bookId == row.id && player.isPlaying ? "pause.circle.fill" : "play.circle.fill")
                .font(.title2)
            }
            .buttonStyle(.borderless)
            .foregroundStyle(audibolaViolet)
          }
          .padding(.vertical, 4)
          .listRowBackground(
            RoundedRectangle(cornerRadius: 10)
              .fill(Theme.card)
              .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border, lineWidth: 1))
          )
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .padding(.horizontal, 12)
        .padding(.top, 8)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Theme.bg)
  }

  private func libraryContains(_ id: String) -> Bool { store.entry(id) != nil }

  private func add(_ row: SearchRow) {
    store.ensureEntry(id: row.id, title: row.title, author: row.author, poster: row.poster, format: row.format)
  }

  @MainActor
  private func play(_ row: SearchRow) async {
    add(row) // checkpoints need a library entry (library.js semantics)
    await store.play(id: row.id)
  }

  @MainActor
  private func run() async {
    let q = query.trimmingCharacters(in: .whitespaces)
    guard !q.isEmpty else { return }
    busy = true
    searched = true
    defer { busy = false }
    do {
      rows = try await Engine.search(q)
    } catch {
      rows = []
      store.lastError = error.localizedDescription
    }
  }
}

// MARK: - Settings

struct SettingsView: View {
  @Environment(LibraryStore.self) private var store
  @State private var settings = Settings.shared
  @State private var torboxKey = ""
  @State private var syncSecret = ""
  @State private var grUser = ""
  @State private var torboxTestResult: String?
  @State private var testing = false
  @State private var syncing = false
  @State private var syncMessage: String?
  @State private var checkingUpdate = false
  @State private var updateResult: GitHubRelease?
  @State private var updateError: String?

  static let version = "4.8.4" // spec: hardcoded display version

  var body: some View {
    Form {
      Section("Connection") {
        HStack {
          SecureField("TorBox API key", text: $torboxKey)
          Button(testing ? "Testing…" : "Test") { Task { await testTorbox() } }
            .disabled(testing || torboxKey.isEmpty)
        }
        if let r = torboxTestResult {
          Text(r).font(.caption).foregroundStyle(torboxTestResult?.hasPrefix("✓") == true ? .green : .orange)
        }
        Toggle("Instant-only search (hide uncached torrents)", isOn: Binding(
          get: { settings.instantOnly }, set: { settings.instantOnly = $0 }))
      }
      Section("Goodreads") {
        TextField("Goodreads user id", text: $grUser, prompt: Text("41427358"))
          .frame(maxWidth: 260)
          .onSubmit { settings.grUser = grUser.trimmingCharacters(in: .whitespaces) }
        LabeledContent("Shelf") { Text(settings.grShelf) }
      }
      Section("Sync") {
        HStack {
          SecureField("Sync secret (8+ characters)", text: $syncSecret)
          Button("Save") {
            settings.syncSecret = syncSecret
            syncSecret = settings.syncSecret // show trimmed/stored value
          }
        }
        Toggle("Auto-sync on launch", isOn: Binding(
          get: { settings.autoSyncAtLaunch }, set: { settings.autoSyncAtLaunch = $0 }))
        HStack {
          Button(syncing ? "Syncing…" : "Sync now") { Task { await syncNow() } }
            .disabled(syncing)
          if let m = syncMessage { Text(m).font(.caption).foregroundStyle(.secondary) }
          else if settings.lastSyncAt > 0 {
            Text("Last sync: \(Self.stamp(settings.lastSyncAt))")
              .font(.caption).foregroundStyle(.secondary)
          }
        }
      }
      Section("About") {
        HStack {
          LabeledContent("Version", value: Self.version)
          Spacer()
          Button(checkingUpdate ? "Checking…" : "Check for update") { Task { await checkUpdate() } }
            .disabled(checkingUpdate)
        }
        if let u = updateResult {
          HStack {
            Text("Latest release: \(u.tag_name)")
              .foregroundStyle(u.tag_name == "v\(Self.version)" || u.tag_name == Self.version ? Color.green : Color.yellow)
            Button("Open release") {
              if let url = URL(string: u.html_url) { NSWorkspace.shared.open(url) }
            }
          }
        }
        if let e = updateError { Text(e).font(.caption).foregroundStyle(.orange) }
      }
    }
    .formStyle(.grouped)
    // The 640pt cap shrank the form's own scroll view to a narrow strip —
    // wheel-scrolling only worked while the cursor was on that strip.
    .scrollContentBackground(.hidden)
    .background(Theme.bg)
    .onAppear {
      torboxKey = settings.torboxKey
      syncSecret = settings.syncSecret
      grUser = settings.grUser
    }
  }

  static func stamp(_ ms: Int64) -> String {
    let d = Date(timeIntervalSince1970: Double(ms) / 1000)
    let f = DateFormatter()
    f.dateStyle = .medium
    f.timeStyle = .short
    return f.string(from: d)
  }

  @MainActor private func testTorbox() async {
    testing = true
    settings.torboxKey = torboxKey
    let ok = await TorBox.validateKey(settings.torboxKey)
    torboxTestResult = ok ? "✓ Key works" : "✗ TorBox rejected the key"
    testing = false
  }

  @MainActor private func syncNow() async {
    syncing = true
    syncMessage = nil
    do {
      let r = try await SyncClient.syncNow(store: store)
      syncMessage = "+\(r.added) ~\(r.updated) · elsewhere \(r.elsewhere)"
    } catch {
      syncMessage = error.localizedDescription
    }
    syncing = false
  }

  @MainActor private func checkUpdate() async {
    checkingUpdate = true
    updateError = nil
    do {
      updateResult = try await GitHub.latestRelease()
    } catch {
      updateError = "Update check failed: \(error.localizedDescription)"
    }
    checkingUpdate = false
  }
}

// MARK: - GitHub releases (releaseAlerts.js / github.js on the phone)

struct GitHubRelease: Decodable {
  let tag_name: String
  let html_url: String
  enum CodingKeys: String, CodingKey { case tag_name, html_url }
}

enum GitHub {
  static func latestRelease() async throws -> GitHubRelease {
    var req = URLRequest(url: URL(string: "https://api.github.com/repos/nickeykhem/Audibola/releases/latest")!)
    req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
    let (data, _) = try await httpClient.data(for: req)
    guard let rel = try? JSONDecoder().decode(GitHubRelease.self, from: data) else {
      throw APIError.notJSON
    }
    return rel
  }
}

// MARK: - Player bar

struct PlayerBar: View {
  @Environment(PlayerModel.self) private var player
  @State private var scrubValue = 0.0

  var body: some View {
    HStack(spacing: 12) {
      CoverCell(poster: player.poster) {
        Image(systemName: "book.closed").foregroundStyle(.secondary)
      }
      .frame(width: 44)

      VStack(alignment: .leading, spacing: 2) {
        Text(player.title).font(.callout).lineLimit(1)
        if let a = player.author { Text(a).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
      }
      .frame(width: 160, alignment: .leading)

      Button { player.skip(-30) } label: { Image(systemName: "gobackward.30") }
        .buttonStyle(.borderless).help("Back 30 s")
      Button { player.toggle() } label: {
        if player.loading {
          ProgressView().controlSize(.small).frame(width: 33, height: 30)
        } else {
          Image(systemName: player.isPlaying ? "pause.circle.fill" : "play.circle.fill")
            .font(.system(size: 28))
            .foregroundStyle(audibolaViolet)
        }
      }
      .buttonStyle(.borderless)
      Button { player.skip(30) } label: { Image(systemName: "goforward.30") }
        .buttonStyle(.borderless).help("Forward 30 s")

      // Seek slider: whole-position across the current part (the Mac keeps
      // the bar simple; multi-part books advance automatically). Dragging
      // writes scrubValue only; the seek happens once on release.
      VStack(spacing: 0) {
        Slider(
          value: Binding(
            get: { player.isScrubbing ? scrubValue : min(player.position, max(player.duration, 0.01)) },
            set: { scrubValue = $0 }
          ),
          in: 0...max(player.duration, 0.01),
          onEditingChanged: { started in
            player.isScrubbing = started
            if started { scrubValue = player.position }
            else { player.seek(to: scrubValue) }
          }
        )
        .disabled(player.duration <= 0)
        .tint(audibolaViolet)
        HStack {
          Text(Self.time(player.position)).font(.caption2).foregroundStyle(.secondary)
          Spacer()
          Text(player.duration > 0 ? Self.time(player.duration) : "--:--")
            .font(.caption2).foregroundStyle(.secondary)
        }
      }
      .frame(minWidth: 200)

      // Speed menu — 0.8 … 2.0 (settings.js SPEED_OPTIONS) plus the book's
      // restored rate when it isn't a preset (e.g. 0.9× from the phone).
      Menu {
        ForEach(Self.speedOptions(player.speed), id: \.self) { s in
          Button {
            player.setSpeed(s)
          } label: {
            if abs(player.speed - s) < 0.001 {
              Label("\(s, specifier: "%g")×", systemImage: "checkmark")
            } else {
              Text("\(s, specifier: "%g")×")
            }
          }
        }
      } label: {
        Text("\(player.speed, specifier: "%g")×")
          .frame(width: 40)
      }
      .menuStyle(.borderlessButton)
      .frame(width: 56)

      Button { player.close() } label: { Image(systemName: "xmark.circle") }
        .buttonStyle(.borderless).help("Close player")
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 8)
    .background(
      LinearGradient(colors: Theme.playerGradient, startPoint: .top, endPoint: .bottom)
        .overlay(Rectangle().fill(Theme.border).frame(height: 1), alignment: .top)
    )
  }

  static func speedOptions(_ current: Double) -> [Double] {
    let base = [0.8, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0]
    return base.contains(current) ? base : (base + [current]).sorted()
  }

  static func time(_ t: Double) -> String {
    guard t.isFinite, t >= 0 else { return "0:00" }
    let s = Int(t)
    if s >= 3600 { return String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) }
    return String(format: "%d:%02d", s / 60, s % 60)
  }
}
