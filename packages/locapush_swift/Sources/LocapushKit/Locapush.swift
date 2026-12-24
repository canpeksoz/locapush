import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum LocapushError: Error, Equatable {
  case http(status: Int, url: URL)
  case badFile(locale: String)
}

/// Over-the-air strings for one Locapush project.
///
/// `start` reads what is already on the device (the newer of the copy shipped in the app and the
/// cache), so strings are there on the first frame, then checks for a newer release in the
/// background. A downloaded release applies on the NEXT launch, never in the middle of a session.
public final class Locapush: @unchecked Sendable {
  /// GET a URL, return the body and the HTTP status. Injectable for tests.
  public typealias Fetch = @Sendable (URL) async throws -> (Data, Int)

  public static let defaultBundleBaseURL = URL(
    string: "https://storage.googleapis.com/gen-lang-client-0920754511-bundles")!

  /// The instance the last `start` created.
  public private(set) static var shared: Locapush?

  public let projectId: String
  private let bundleBaseURL: URL
  private let cacheDirectory: URL
  private let fallbackLocale: String
  private let fetch: Fetch
  private let lock = NSLock()

  private var root: URL?
  private var manifest: BundleManifest?
  private var tables: [(locale: String, strings: [String: String])] = []
  private var currentLocale: String

  /// - Parameters:
  ///   - bundledDirectory: the release shipped inside the app, as `locapush-fetch` writes it
  ///     (a folder reference named `Locapush` in the app target by default).
  ///   - locale: nil picks the first of the user's preferred languages the release has.
  @discardableResult
  public static func start(
    projectId: String,
    bundleBaseURL: URL = defaultBundleBaseURL,
    fallbackLocale: String = "en",
    locale: String? = nil,
    bundledDirectory: URL? = Bundle.main.url(forResource: "Locapush", withExtension: nil),
    cacheDirectory: URL? = nil,
    fetch: Fetch? = nil,
    checkForUpdate: Bool = true
  ) -> Locapush {
    let cache =
      cacheDirectory
      ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("locapush").appendingPathComponent(projectId)
    let instance = Locapush(
      projectId: projectId, bundleBaseURL: bundleBaseURL, cacheDirectory: cache,
      fallbackLocale: fallbackLocale, fetch: fetch ?? Locapush.urlSessionFetch)
    instance.load(bundledDirectory: bundledDirectory, preferredLocale: locale)
    shared = instance
    if checkForUpdate { Task.detached { try? await instance.update() } }
    return instance
  }

  init(projectId: String, bundleBaseURL: URL, cacheDirectory: URL, fallbackLocale: String, fetch: @escaping Fetch) {
    self.projectId = projectId
    self.bundleBaseURL = bundleBaseURL
    self.cacheDirectory = cacheDirectory
    self.fallbackLocale = normalizeLocaleCode(fallbackLocale)
    self.fetch = fetch
    self.currentLocale = normalizeLocaleCode(fallbackLocale)
  }

  /// `NSLock.withLock` needs iOS 16; this package supports iOS 15.
  private func locked<T>(_ body: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return body()
  }

  // MARK: Reading

  /// The release in use, nil when nothing could be read (every key renders as its own name).
  public var version: Int? { locked { manifest?.version } }

  /// The locales the release in use publishes, sorted.
  public var availableLocales: [String] { locked { manifest?.locales.keys.sorted() ?? [] } }

  /// The locale strings are read in. Setting it reloads the fallback chain for the new locale.
  public var locale: String {
    get { locked { currentLocale } }
    set { locked { selectLocale(newValue) } }
  }

  /// The string for `key`, with `{name}` placeholders filled from `args`. A key no locale in the
  /// chain has renders as the key itself.
  public func string(_ key: String, _ args: [String: Any] = [:]) -> String {
    let (template, locale) = lookup(key)
    guard let template else { return key }
    return formatMessage(template, locale: locale, args: args)
  }

  /// An ICU plural string, with `count` as its `{count}` argument.
  public func plural(_ key: String, count: Int, _ args: [String: Any] = [:]) -> String {
    var all = args
    all["count"] = count
    return string(key, all)
  }

  /// Every string of the locale in use and its fallbacks, the source locale left out: what an app
  /// with its own lookup (a String Catalog, a dictionary) overlays on the strings it ships.
  public var translations: [String: String] {
    locked {
      var out: [String: String] = [:]
      for table in tables.reversed() where table.locale != manifest?.sourceLocale {
        out.merge(table.strings) { _, new in new }
      }
      return out
    }
  }

  private func lookup(_ key: String) -> (String?, String) {
    locked {
      for table in tables { if let value = table.strings[key] { return (value, table.locale) } }
      return (nil, currentLocale)
    }
  }

  // MARK: Loading

  private func load(bundledDirectory: URL?, preferredLocale: String?) {
    let cached = readManifest(in: cacheDirectory).map { (cacheDirectory, $0) }
    let bundled = bundledDirectory.flatMap { dir in readManifest(in: dir).map { (dir, $0) } }
    let chosen = [cached, bundled].compactMap { $0 }.max { $0.1.version < $1.1.version }
    locked {
      root = chosen?.0
      manifest = chosen?.1
      selectLocale(preferredLocale ?? deviceLocale())
    }
  }

  /// The first preferred language whose chain reaches a published locale other than the source.
  private func deviceLocale() -> String {
    guard let manifest else { return fallbackLocale }
    for preferred in Locale.preferredLanguages {
      if fallbackChain(preferred, sourceLocale: nil).contains(where: { manifest.locales[$0] != nil }) {
        return preferred
      }
    }
    return manifest.sourceLocale
  }

  /// Caller holds `lock`.
  private func selectLocale(_ code: String) {
    currentLocale = normalizeLocaleCode(code)
    guard let root, let manifest else {
      tables = []
      return
    }
    tables = fallbackChain(currentLocale, sourceLocale: manifest.sourceLocale).compactMap { code in
      guard let entry = manifest.locales[code],
        let data = try? Data(contentsOf: root.appendingPathComponent(entry.path)),
        hashMatches(data, entry.hash),
        let bundle = try? JSONDecoder().decode(LocaleBundle.self, from: data)
      else { return nil }
      return (code, bundle.strings)
    }
  }

  // MARK: Updating

  /// Downloads the newest release into the cache, for the next launch. Returns false when the
  /// cache already holds it. A failure leaves the previous release intact.
  @discardableResult
  public func update() async throws -> Bool {
    try await Locapush.download(
      projectId: projectId, bundleBaseURL: bundleBaseURL, into: cacheDirectory, fetch: fetch)
  }

  /// Writes the newest release of `projectId` into `directory` in the bucket's own layout
  /// (`manifest.json` and `<version>/<locale>.json`). Files whose hash did not change are copied
  /// from the previous release instead of downloaded. The manifest is written LAST, so a reader
  /// never sees a manifest whose files are missing.
  @discardableResult
  public static func download(
    projectId: String, bundleBaseURL: URL = defaultBundleBaseURL, into directory: URL,
    fetch: Fetch? = nil
  ) async throws -> Bool {
    let fetch = fetch ?? urlSessionFetch
    let fm = FileManager.default
    let root = bundleRoot(bundleBaseURL, projectId)
    let manifestURL = root.appendingPathComponent(manifestObjectName)
    let (manifestData, status) = try await fetch(manifestURL)
    guard status == 200 else { throw LocapushError.http(status: status, url: manifestURL) }
    let remote = try JSONDecoder().decode(BundleManifest.self, from: manifestData)
    let current = readManifest(in: directory)
    if let current, current.version >= remote.version { return false }

    // shortcut: downloads every published locale (each is a few KB); fetch only the chain if
    // projects grow to many large locales.
    for (code, entry) in remote.locales {
      let target = directory.appendingPathComponent(entry.path)
      try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
      if let old = current?.locales[code], old.hash == entry.hash,
        let data = try? Data(contentsOf: directory.appendingPathComponent(old.path)),
        hashMatches(data, entry.hash)
      {
        try data.write(to: target, options: .atomic)
        continue
      }
      let url = root.appendingPathComponent(entry.path)
      let (data, status) = try await fetch(url)
      guard status == 200 else { throw LocapushError.http(status: status, url: url) }
      guard hashMatches(data, entry.hash) else { throw LocapushError.badFile(locale: code) }
      try data.write(to: target, options: .atomic)
    }
    try manifestData.write(to: directory.appendingPathComponent(manifestObjectName), options: .atomic)

    if let current, current.version != remote.version {
      try? fm.removeItem(at: directory.appendingPathComponent(String(current.version)))
    }
    return true
  }

  static let urlSessionFetch: Fetch = { url in
    let (data, response) = try await URLSession.shared.data(from: url)
    return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
  }
}

func readManifest(in directory: URL) -> BundleManifest? {
  guard let data = try? Data(contentsOf: directory.appendingPathComponent(manifestObjectName)) else {
    return nil
  }
  return try? JSONDecoder().decode(BundleManifest.self, from: data)
}
