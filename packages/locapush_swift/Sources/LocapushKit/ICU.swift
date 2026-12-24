import Foundation

// The ICU subset the panel produces: `{name}` placeholders, and `plural` / `select` constructs
// with `=N` and keyword options, `#` for the number, `''` for a literal apostrophe.

/// Renders a published string. Placeholders with no argument are left standing, like the
/// Flutter SDK, so a missing argument shows as `{name}` rather than as a silent gap.
func formatMessage(_ template: String, locale: String, args: [String: Any]) -> String {
  guard containsConstruct(template) else { return interpolate(template, args) }
  return render(template, locale: locale, args: args, number: nil)
    .replacingOccurrences(of: "''", with: "'")
}

private func containsConstruct(_ text: String) -> Bool {
  text.range(of: #"\{\s*[A-Za-z_][A-Za-z0-9_]*\s*,\s*(plural|select)\s*,"#, options: .regularExpression)
    != nil
}

private func interpolate(_ text: String, _ args: [String: Any]) -> String {
  guard let regex = try? NSRegularExpression(pattern: #"\{([A-Za-z_][A-Za-z0-9_]*)\}"#) else {
    return text
  }
  var out = text
  for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed() {
    guard let whole = Range(match.range, in: text), let name = Range(match.range(at: 1), in: text),
      let value = args[String(text[name])]
    else { continue }
    out.replaceSubrange(whole, with: "\(value)")
  }
  return out
}

/// Index just past the `}` closing the `{` at `open`, or nil when it never closes.
private func closingBrace(_ chars: [Character], from open: Int) -> Int? {
  var depth = 0
  for i in open..<chars.count {
    if chars[i] == "{" { depth += 1 }
    if chars[i] == "}" {
      depth -= 1
      if depth == 0 { return i + 1 }
    }
  }
  return nil
}

private func render(_ text: String, locale: String, args: [String: Any], number: Int?) -> String {
  let chars = Array(text)
  var out = ""
  var i = 0
  while i < chars.count {
    let c = chars[i]
    if c == "#", let number {
      out += String(number)
      i += 1
    } else if c == "{", let end = closingBrace(chars, from: i) {
      out += renderArgument(String(chars[(i + 1)..<(end - 1)]), locale: locale, args: args)
      i = end
    } else {
      out.append(c)
      i += 1
    }
  }
  return out
}

private func renderArgument(_ body: String, locale: String, args: [String: Any]) -> String {
  let parts = body.split(separator: ",", maxSplits: 2, omittingEmptySubsequences: false)
  let name = parts[0].trimmingCharacters(in: .whitespaces)
  guard parts.count == 3 else { return args[name].map { "\($0)" } ?? "{\(body)}" }
  let kind = parts[1].trimmingCharacters(in: .whitespaces)
  let options = parseOptions(String(parts[2]))
  let value = args[name]

  if kind == "plural" {
    let count = (value as? Int) ?? (value as? Double).map { Int($0) } ?? Int("\(value ?? "")")
    guard let count else { return options["other"].map { render($0, locale: locale, args: args, number: nil) } ?? "" }
    let message = options["=\(count)"] ?? options[pluralCategory(count, locale: locale)] ?? options["other"] ?? ""
    return render(message, locale: locale, args: args, number: count)
  }
  if kind == "select" {
    let message = value.flatMap { options["\($0)"] } ?? options["other"] ?? ""
    return render(message, locale: locale, args: args, number: nil)
  }
  return "{\(body)}"
}

/// `one{# day} other{# days}` into selector to message.
private func parseOptions(_ text: String) -> [String: String] {
  let chars = Array(text)
  var options: [String: String] = [:]
  var i = 0
  while i < chars.count {
    while i < chars.count && chars[i].isWhitespace { i += 1 }
    var selector = ""
    while i < chars.count && chars[i] != "{" && !chars[i].isWhitespace {
      selector.append(chars[i])
      i += 1
    }
    while i < chars.count && chars[i].isWhitespace { i += 1 }
    guard i < chars.count, chars[i] == "{", let end = closingBrace(chars, from: i) else { break }
    options[selector] = String(chars[(i + 1)..<(end - 1)])
    i = end
  }
  return options
}
