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
  }
}
