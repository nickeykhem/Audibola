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
        Button("Settings") { LibraryStore.shared.tab = .settings }.keyboardShortcut("5")
      }
      CommandMenu("Playback") {
        Button("Play/Pause") { PlayerModel.shared.toggle() }.keyboardShortcut("p")
        Button("Back 30 Seconds") { PlayerModel.shared.skip(-30) }.keyboardShortcut(.leftArrow)
        Button("Forward 30 Seconds") { PlayerModel.shared.skip(30) }.keyboardShortcut(.rightArrow)
        Button("Close Player") { PlayerModel.shared.close() }
          .keyboardShortcut("w", modifiers: [.command, .shift])
      }
    }
  }
}
