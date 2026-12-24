import Foundation

// The published bundle format, read only. Mirror of packages/shared/src/bundle.ts and of
// locapush_flutter/lib/src/wire.dart: every name here is a wire name already in the bucket.

public enum TextDirection: String, Codable, Sendable { case ltr, rtl }

public struct ManifestLocaleEntry: Codable, Equatable, Sendable {
  /// Version-relative object path, e.g. `12/tr.json`.
  public let path: String
  /// First 8 hex characters of SHA-256 over the file's raw bytes.
  public let hash: String
  public let bytes: Int
  public let dir: TextDirection
}

/// `bundles/{projectId}/manifest.json`, the only mutable object in a bundle tree.
public struct BundleManifest: Codable, Equatable, Sendable {
  public let version: Int
  public let publishedAt: String
  public let sourceLocale: String
  public let locales: [String: ManifestLocaleEntry]
}

/// `bundles/{projectId}/{version}/{locale}.json`, immutable once written.
struct LocaleBundle: Decodable {
  let locale: String
  let dir: TextDirection
  let strings: [String: String]
}

let manifestObjectName = "manifest.json"
let bundleHashLength = 8

/// Hashed over the raw bytes as downloaded, never over re-encoded JSON.
func bundleHash(_ data: Data) -> String { String(sha256Hex(data).prefix(bundleHashLength)) }

func hashMatches(_ data: Data, _ expected: String) -> Bool {
  expected.count == bundleHashLength && bundleHash(data) == expected.lowercased()
}

/// The project's bundle tree: `<base>/bundles/<projectId>`.
func bundleRoot(_ base: URL, _ projectId: String) -> URL {
  base.appendingPathComponent("bundles").appendingPathComponent(projectId)
}
