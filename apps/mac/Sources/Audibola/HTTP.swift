// HTTP.swift — fetch helpers porting src/solo/transport.js (fetchJson/fetchHtml).
import Foundation

/// GET a URL, expect a JSON object back.
func fetchJSON(_ url: String, headers: [String: String] = [:]) async throws -> JSONDict {
  var req = URLRequest(url: URL(string: url)!)
  for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
  let (data, _) = try await httpClient.data(for: req)
  guard let obj = try? JSONSerialization.jsonObject(with: data) as? JSONDict else { throw APIError.notJSON }
  return obj
}

/// GET a URL as text (Goodreads widget snippet).
func fetchText(_ url: String, headers: [String: String] = [:]) async throws -> String {
  var req = URLRequest(url: URL(string: url)!)
  for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
  let (data, _) = try await httpClient.data(for: req)
  return String(decoding: data, as: UTF8.self)
}
