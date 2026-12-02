// B64.swift — port of src/solo/b64.js. The byte-identical base64url matters:
// item ids are base64url(JSON), so Mac-produced ids must match phone ids.
// JS specifics ported: NO padding characters, alphabet "-" "_" (the JS codec
// simply never appends "=" and maps /→_ +→-).
import Foundation

enum B64 {
  /// bytesToB64url in b64.js.
  static func bytesToB64url(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "=", with: "")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "+", with: "-")
  }

  /// b64urlToBytes in b64.js (invalid chars are skipped by the JS scanner;
  /// we restore the standard alphabet and add padding back for Data).
  static func b64urlToBytes(_ s: String) -> Data? {
    var b64 = s
      .replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    while b64.hasSuffix("=") { b64.removeLast() }
    let pad = (4 - b64.count % 4) % 4
    return Data(base64Encoded: b64 + String(repeating: "=", count: pad))
  }
}
