// Theme.swift — 1:1 port of apps/mobile/src/theme.js. Same colours as the
// phone app: violet-black background, card panels, gradient covers/player.
import SwiftUI

extension Color {
  init(hex: UInt32) {
    self.init(
      red: Double((hex >> 16) & 0xFF) / 255.0,
      green: Double((hex >> 8) & 0xFF) / 255.0,
      blue: Double(hex & 0xFF) / 255.0
    )
  }
}

enum Theme {
  // theme.js tokens
  static let bg = Color(hex: 0x15101C)
  static let card = Color(hex: 0x221A2E)
  static let border = Color(hex: 0x3A3147)
  static let text = Color(hex: 0xECE8F1)
  static let sub = Color(hex: 0xA99FB8)
  static let dim = Color(hex: 0x8F859E)
  static let accent = Color(hex: 0x8B5CF6)   // violet (default accent)
  static let accent2 = Color(hex: 0x6D28D9)
  static let button = Color(hex: 0x7C3AED)
  static let good = Color(hex: 0x22C55E)
  static let warn = Color(hex: 0xF59E0B)
  static let danger = Color(hex: 0xF87171)

  // gradients (theme.js arrays → SwiftUI gradients)
  static let coverGradient = [Color(hex: 0x3D3157), Color(hex: 0x241B33)]
  static let playerGradient = [Color(hex: 0x2C2140), Color(hex: 0x15101C)]
  static let headerGradient = [Color(hex: 0x271D3A), Color(hex: 0x15101C)]
  static let buttonGradient = [Color(hex: 0x7C3AED), Color(hex: 0x6D28D9)]
}

extension View {
  /// Card panel like the phone's `card` surfaces: rounded #221a2e + border.
  func cardPanel(padding: CGFloat = 10, corner: CGFloat = 12) -> some View {
    self
      .padding(padding)
      .background(Theme.card)
      .clipShape(RoundedRectangle(cornerRadius: corner))
      .overlay(RoundedRectangle(cornerRadius: corner).stroke(Theme.border, lineWidth: 1))
  }
}
