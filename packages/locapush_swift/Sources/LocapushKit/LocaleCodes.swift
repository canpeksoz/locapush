import Foundation

// Port of locapush_flutter/lib/src/locale_codes.dart.

private let likelyChineseScript: [String: String] = [
  "CN": "zh-Hans", "SG": "zh-Hans", "MY": "zh-Hans",
  "TW": "zh-Hant", "HK": "zh-Hant", "MO": "zh-Hant",
]

/// `pt_br` and `PT-BR` become `pt-BR`; a four-letter script is title-cased (`zh-Hant`).
func normalizeLocaleCode(_ code: String) -> String {
  let parts = code.trimmingCharacters(in: .whitespaces)
    .split(whereSeparator: { $0 == "-" || $0 == "_" }).map(String.init)
  guard let first = parts.first else { return "" }
  var out = [first.lowercased()]
  for part in parts.dropFirst() {
    let alpha = part.allSatisfy { $0.isLetter }
    if part.count == 4 && alpha {
      out.append(part.prefix(1).uppercased() + part.dropFirst().lowercased())
    } else if part.count == 2 && alpha {
      out.append(part.uppercased())
    } else {
      out.append(part.lowercased())
    }
  }
  return out.joined(separator: "-")
}

/// `pt-BR`, then `pt`, then the source locale, each once. Chinese gains its script first.
func fallbackChain(_ code: String, sourceLocale: String?) -> [String] {
  var chain: [String] = []
  func push(_ candidate: String?) {
    guard let candidate else { return }
    let normalized = normalizeLocaleCode(candidate)
    if !normalized.isEmpty && !chain.contains(normalized) { chain.append(normalized) }
  }
  var current = normalizeLocaleCode(code)
  push(current)
  let parts = current.split(separator: "-").map(String.init)
  if parts.first == "zh" && !(parts.count > 1 && parts[1].count == 4) {
    push(parts.count > 1 ? likelyChineseScript[parts[1]] ?? "zh-Hans" : "zh-Hans")
  }
  while let dash = current.lastIndex(of: "-") {
    current = String(current[..<dash])
    push(current)
  }
  push(sourceLocale)
  return chain
}
