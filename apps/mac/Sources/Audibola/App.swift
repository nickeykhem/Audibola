// App.swift — SwiftUI entry point. On launch: load the library and, when a
// sync secret + auto-sync are set, sync in the background (sync.js
// autoSyncOnLaunch: fire-and-forget, never blocks or alarms).
import SwiftUI
import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_ notification: Notification) {
    // Bare `swift build` executables launch as background apps; behave like a
    // regular one while we run unbundled.
    NSApp.setActivationPolicy(.regular)
    NSApp.activate(ignoringOtherApps: true)
    // Test hook: `Audibola --shelf-probe` prints the Goodreads row count and
    // exits (verifies grUser + widget fetch + parse without GUI clicking).
    if CommandLine.arguments.contains("--shelf-probe") {
      Task { @MainActor in
        let uid = Settings.shared.grUser
        do {
          let rows = try await Engine.shelf(userId: uid, shelf: Settings.shared.grShelf)
          print("SHELF_PROBE uid=\(uid.isEmpty ? "EMPTY" : "set") rows=\(rows.count) first=\(rows.first?.title ?? "-")")
        } catch {
          print("SHELF_PROBE FAILED: \(error.localizedDescription)")
        }
        NSApp.terminate(nil)
      }
    }
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

@main
struct AudibolaApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @State private var store = LibraryStore.shared
  @State private var player = PlayerModel.shared

  var body: some Scene {
    WindowGroup("Audibola") {
      RootView()
        .environment(store)
        .environment(player)
        .frame(minWidth: 760, minHeight: 480)
        .task { await store.startup() }
    }
    .windowStyle(.titleBar)
    .defaultSize(width: 980, height: 640)
    .windowResizability(.contentMinSize)
    .commands {
      // Real menu-bar shortcuts like any native Mac app.
      CommandMenu("Go To") {
        Button("Library") { LibraryStore.shared.tab = .library }.keyboardShortcut("1")
        Button("Discover") { LibraryStore.shared.tab = .discover }.keyboardShortcut("2")
        Button("Search") { LibraryStore.shared.tab = .search }.keyboardShortcut("3")
        Button("Downloads") { LibraryStore.shared.tab = .downloads }.keyboardShortcut("4")
      }
      CommandMenu("Playback") {
        Button("Play/Pause") { PlayerModel.shared.toggle() }.keyboardShortcut("p")
        Button("Back 30 Seconds") { PlayerModel.shared.skip(-30) }.keyboardShortcut(.leftArrow)
        Button("Forward 30 Seconds") { PlayerModel.shared.skip(30) }.keyboardShortcut(.rightArrow)
        Button("Read Along (ebook)") { LibraryStore.shared.toggleReader() }.keyboardShortcut("r")
        Button("Close Player") { PlayerModel.shared.close() }
          .keyboardShortcut("w", modifiers: [.command, .shift])
      }
    }

    // Native Preferences window (⌘,) — replaced the Settings sidebar tab.
    // (SwiftUI.Settings — our own `Settings` model class shadows the name.)
    // NOTE: scenes don't inherit .environment() from the WindowGroup — the
    // Settings window crashed on open without injecting these explicitly.
    SwiftUI.Settings {
      SettingsScreen()
        .environment(store)
        .environment(player)
    }

    // Music.app-style Now Playing item in the system menu bar.
    MenuBarExtra {
      MenuBarNowPlaying()
        .environment(store)
        .environment(player)
    } label: {
      Image(systemName: player.bookId == nil ? "headphones"
            : player.isPlaying ? "waveform" : "play.circle")
    }
  }
}

/// The ⌘, Preferences window content (SettingsView sized for a settings
/// window rather than the sidebar tab it used to live in).
struct SettingsScreen: View {
  var body: some View {
    SettingsView()
      .frame(width: 560, height: 560)
  }
}

/// Menu-bar dropdown: playback controls without bringing the window forward.
struct MenuBarNowPlaying: View {
  @Environment(LibraryStore.self) private var store
  @Environment(PlayerModel.self) private var player

  var body: some View {
    if let id = player.bookId {
      Text(player.title).lineLimit(1)
      if let author = player.author, !author.isEmpty {
        Text("by \(author)").lineLimit(1)
      }
      Divider()
      Button(player.isPlaying ? "Pause" : "Play/Pause") { player.toggle() }
      Button("Back 30 Seconds") { player.skip(-30) }
      Button("Forward 30 Seconds") { player.skip(30) }
      Divider()
      Button("Close Player") { player.close() }
      Button("Remove from Library…") {
        store.removeBook(id)
        player.close()
      }
    } else {
      Text("Nothing playing").foregroundStyle(.secondary)
    }
    Divider()
    Button("Show Audibola") {
      NSApp.activate(ignoringOtherApps: true)
      NSApp.windows.first(where: { $0.canBecomeMain && !($0 is NSPanel) })?
        .makeKeyAndOrderFront(nil)
    }
  }
}
