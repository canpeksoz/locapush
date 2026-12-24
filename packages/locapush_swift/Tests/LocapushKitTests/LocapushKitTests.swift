import Foundation
import XCTest

@testable import LocapushKit

final class WireTests: XCTestCase {
  func testSha256MatchesTheStandardVector() {
    XCTAssertEqual(
      sha256Hex(Data("abc".utf8)),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    XCTAssertEqual(
      sha256Hex(Data(repeating: 0x61, count: 1000)),
      "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3")
  }

  func testHashIsTruncatedAndCaseInsensitive() {
    let data = Data("abc".utf8)
    XCTAssertTrue(hashMatches(data, "BA7816BF"))
    XCTAssertFalse(hashMatches(data, "ba7816b"))
  }

  func testBundleRootAppendsTheProjectSegmentOnce() {
    let base = URL(string: "https://storage.googleapis.com/bucket/")!
    XCTAssertEqual(
      bundleRoot(base, "p1").appendingPathComponent("3/tr.json").absoluteString,
      "https://storage.googleapis.com/bucket/bundles/p1/3/tr.json")
  }
}

final class LocaleTests: XCTestCase {
  func testNormalizes() {
    XCTAssertEqual(normalizeLocaleCode("pt_br"), "pt-BR")
    XCTAssertEqual(normalizeLocaleCode("ZH-hant-tw"), "zh-Hant-TW")
  }

  func testFallbackChain() {
    XCTAssertEqual(fallbackChain("pt-BR", sourceLocale: "en"), ["pt-BR", "pt", "en"])
    XCTAssertEqual(fallbackChain("zh-TW", sourceLocale: "en"), ["zh-TW", "zh-Hant", "zh", "en"])
    XCTAssertEqual(fallbackChain("en-GB", sourceLocale: "en"), ["en-GB", "en"])
  }
}

final class PluralTests: XCTestCase {
  func testCategories() {
    XCTAssertEqual(pluralCategory(1, locale: "en"), "one")
    XCTAssertEqual(pluralCategory(0, locale: "en"), "other")
    XCTAssertEqual(
      [1, 2, 5, 11, 21, 22, 25, 111, 1021].map { pluralCategory($0, locale: "ru") },
      ["one", "few", "many", "many", "one", "few", "many", "many", "one"])
    XCTAssertEqual(
      [0, 1, 2, 3, 11, 100, 103, 1011].map { pluralCategory($0, locale: "ar") },
      ["zero", "one", "two", "few", "many", "other", "few", "many"])
    XCTAssertEqual(pluralCategory(2_000_000, locale: "fr"), "many")
    XCTAssertEqual(pluralCategory(2_000_001, locale: "fr"), "other")
    XCTAssertEqual(pluralCategory(1, locale: "pt-BR"), "one")
    XCTAssertEqual(pluralCategory(1, locale: "xx"), "one")
  }
}

final class FormatTests: XCTestCase {
  func testPlaceholders() {
    XCTAssertEqual(formatMessage("Hi {name}", locale: "en", args: ["name": "Cem"]), "Hi Cem")
    XCTAssertEqual(formatMessage("Hi {name}", locale: "en", args: [:]), "Hi {name}")
  }

  func testPlural() {
    let icu = "{count, plural, =0{No days} one{# day} other{# days in {place}}}"
    XCTAssertEqual(formatMessage(icu, locale: "en", args: ["count": 0]), "No days")
    XCTAssertEqual(formatMessage(icu, locale: "en", args: ["count": 1]), "1 day")
    XCTAssertEqual(
      formatMessage(icu, locale: "en", args: ["count": 5, "place": "Uludağ"]), "5 days in Uludağ")
    let ru = "{count, plural, one{# день} few{# дня} many{# дней} other{# дня}}"
    XCTAssertEqual(formatMessage(ru, locale: "ru", args: ["count": 22]), "22 дня")
    XCTAssertEqual(formatMessage("l''{count, plural, other{#}}", locale: "fr", args: ["count": 2]), "l'2")
  }

  func testSelect() {
    let icu = "{who, select, me{You} other{Someone}} liked it"
    XCTAssertEqual(formatMessage(icu, locale: "en", args: ["who": "me"]), "You liked it")
    XCTAssertEqual(formatMessage(icu, locale: "en", args: [:]), "Someone liked it")
  }
}

/// A fake bucket: object path to body.
final class FakeBucket: @unchecked Sendable {
  var objects: [String: Data] = [:]
  var requests: [String] = []
  let base = URL(string: "https://bucket.test")!

  func publish(version: Int, source: String = "en", _ locales: [String: [String: String]]) {
    var entries: [String: Any] = [:]
    for (code, strings) in locales {
      let body = try! JSONSerialization.data(
        withJSONObject: ["locale": code, "dir": "ltr", "strings": strings], options: [.sortedKeys])
      objects["bundles/p/\(version)/\(code).json"] = body
      entries[code] = ["path": "\(version)/\(code).json", "hash": bundleHash(body), "bytes": body.count, "dir": "ltr"]
    }
    objects["bundles/p/manifest.json"] = try! JSONSerialization.data(withJSONObject: [
      "version": version, "publishedAt": "2026-12-15T00:00:00Z", "sourceLocale": source, "locales": entries,
    ])
  }

  var fetch: Locapush.Fetch {
    { url in
      let path = String(url.path.dropFirst())
      self.requests.append(path)
      guard let body = self.objects[path] else { return (Data(), 404) }
      return (body, 200)
    }
  }
}

final class UpdateTests: XCTestCase {
  var dir: URL!

  override func setUp() {
    dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  }

  override func tearDown() { try? FileManager.default.removeItem(at: dir) }

  func start(_ bucket: FakeBucket, locale: String = "tr") -> Locapush {
    Locapush.start(
      projectId: "p", bundleBaseURL: bucket.base, locale: locale, bundledDirectory: nil,
      cacheDirectory: dir, fetch: bucket.fetch, checkForUpdate: false)
  }

  func testNothingOnDiskRendersKeys() {
    let sdk = start(FakeBucket())
    XCTAssertNil(sdk.version)
    XCTAssertEqual(sdk.string("home.title"), "home.title")
  }

  func testDownloadAppliesOnNextStartWithFallback() async throws {
    let bucket = FakeBucket()
    bucket.publish(version: 1, ["en": ["a": "Hello", "b": "Only English"], "tr": ["a": "Merhaba"]])
    let first = start(bucket)
    let changed = try await first.update()
    XCTAssertTrue(changed)
    XCTAssertNil(first.version, "a download never swaps strings mid-session")

    let second = start(bucket)
    XCTAssertEqual(second.version, 1)
    XCTAssertEqual(second.string("a"), "Merhaba")
    XCTAssertEqual(second.string("b"), "Only English")
    XCTAssertEqual(second.availableLocales, ["en", "tr"])
    XCTAssertEqual(second.translations, ["a": "Merhaba"], "the source locale is not a translation")
    second.locale = "en"
    XCTAssertEqual(second.string("a"), "Hello")
  }

  func testUnchangedFilesAreCarriedForward() async throws {
    let bucket = FakeBucket()
    bucket.publish(version: 1, ["en": ["a": "Hello"], "tr": ["a": "Merhaba"]])
    try await start(bucket).update()
    bucket.publish(version: 2, ["en": ["a": "Hello"], "tr": ["a": "Selam"]])
    bucket.requests = []
    try await start(bucket).update()
    XCTAssertEqual(Set(bucket.requests), ["bundles/p/manifest.json", "bundles/p/2/tr.json"])
    XCTAssertEqual(start(bucket).string("a"), "Selam")
    let sameVersion = try await start(bucket).update()
    XCTAssertFalse(sameVersion)
  }

  func testABadHashKeepsThePreviousRelease() async throws {
    let bucket = FakeBucket()
    bucket.publish(version: 1, ["en": ["a": "Hello"], "tr": ["a": "Merhaba"]])
    try await start(bucket).update()
    bucket.publish(version: 2, ["en": ["a": "Hello"], "tr": ["a": "Selam"]])
    bucket.objects["bundles/p/2/tr.json"] = Data(#"{"locale":"tr","dir":"ltr","strings":{"a":"X"}}"#.utf8)
    do {
      try await start(bucket).update()
      XCTFail("expected badFile")
    } catch LocapushError.badFile(let locale) {
      XCTAssertEqual(locale, "tr")
    }
    let sdk = start(bucket)
    XCTAssertEqual(sdk.version, 1)
    XCTAssertEqual(sdk.string("a"), "Merhaba")
  }

  func testTheNewerOfBundledAndCacheWins() async throws {
    let bucket = FakeBucket()
    bucket.publish(version: 3, ["en": ["a": "Bundled"]])
    let bundled = dir.appendingPathComponent("bundled")
    try await Locapush.download(projectId: "p", bundleBaseURL: bucket.base, into: bundled, fetch: bucket.fetch)
    let sdk = Locapush.start(
      projectId: "p", bundleBaseURL: bucket.base, locale: "en", bundledDirectory: bundled,
      cacheDirectory: dir.appendingPathComponent("cache"), fetch: bucket.fetch, checkForUpdate: false)
    XCTAssertEqual(sdk.version, 3)
    XCTAssertEqual(sdk.plural("missing", count: 2), "missing")
    XCTAssertEqual(sdk.string("a"), "Bundled")
  }
}
