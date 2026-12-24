/// A bundle root: a manifest and the version directories beside it.
///
/// The bucket, the app's bundled assets and the on-device cache all hold the
/// SAME shape -- `manifest.json` next to `{version}/{locale}.json` -- so they
/// are read through one interface with three backings instead of three readers
/// that can disagree. That is not a tidiness argument: the version-scoped
/// directory is what makes the cache safe to write (see
/// [LocapushMutableBundleRoot.commitManifest]) and it is the layout
/// `bin/fetch_bundled_assets.dart` writes, so an app's assets are a bundle root
/// too.
library;

import 'dart:typed_data';

/// Something a manifest and its locale files can be read out of.
abstract class LocapushBundleRoot {
  /// The bytes of one object, or `null` when it is not there.
  ///
  /// ABSENT IS NOT AN ERROR and every backing has to honour that. An app that
  /// has never published, a developer who has not generated bundled assets yet
  /// and a cache directory that does not exist on first launch are all the
  /// normal case; a thrown exception here would turn each of them into a
  /// crashed launch.
  Future<Uint8List?> read(String relativePath);
}

/// A bundle root that an update can be written into: the on-device cache.
abstract class LocapushMutableBundleRoot extends LocapushBundleRoot {
  /// Write one locale file. Never the manifest -- that is [commitManifest].
  Future<void> writeLocaleFile(String relativePath, List<int> bytes);

  /// Write the cache index: which locale files this device holds, and for which
  /// version. See `LocapushCacheIndex`.
  ///
  /// WRITTEN AFTER EVERY LOCALE FILE AND BEFORE [commitManifest], and the
  /// ordering is the whole of its correctness. After the files, so an index can
  /// never name a path that was not written -- a crash there would otherwise
  /// leave the SDK claiming a version whose bytes it does not have, and the
  /// next update would carry a file forward that is not on disk. Before the
  /// commit, because [pruneVersionsExcept] runs after it and deletes the
  /// previous version directory: an index written last would, on a crash
  /// between the prune and the write, point every entry at files that had just
  /// been deleted.
  ///
  /// Between those two points the index may name a version the manifest does
  /// not yet -- the files are there, the pointer has not moved -- and that
  /// costs nothing, because its only reader re-hashes the bytes before
  /// believing them.
  Future<void> writeCacheIndex(List<int> bytes);

  /// Replace the manifest, which is what makes an update visible.
  ///
  /// THE MANIFEST IS WRITTEN LAST AND IT IS THE COMMIT. This is the same
  /// ordering `functions/src/publish/publish.ts` uses on the bucket, for the
  /// same reason and with the same payoff: locale files land in a version
  /// directory nothing yet names, so a run that dies before this call leaves
  /// the previous manifest naming the previous directory, still complete, still
  /// readable. Inert bytes rather than a half-updated app.
  ///
  /// It is also why the cache is version-scoped at all. A flat cache of
  /// `{locale}.json` would have the new file overwrite the old one under the
  /// old manifest's nose, and a crash between the two writes would leave a
  /// manifest naming v11 beside a `tr.json` from v12.
  Future<void> commitManifest(List<int> bytes);

  /// Drop every version directory except [keepVersion].
  ///
  /// Called only AFTER a commit. Version directories are immutable in the
  /// bucket and never deleted there because an app may still be holding an old
  /// manifest; on a device nothing else reads this cache, so the previous
  /// version is dead the instant the manifest stops naming it, and keeping
  /// every version an app ever downloaded would grow without bound.
  Future<void> pruneVersionsExcept(int keepVersion);
}
