/// The on-device cache: a bundle root backed by a directory.
library;

import 'dart:io';
import 'dart:typed_data';

import 'bundle_root.dart';
import 'cache_index.dart';
import 'wire.dart';

/// A bundle root under one directory on disk.
///
/// Everything is created lazily. The directory not existing is the state of
/// every app that has never completed an update, and it must read as an empty
/// bundle root rather than an error -- see [LocapushBundleRoot.read].
class LocapushDirectoryBundleRoot extends LocapushMutableBundleRoot {
  LocapushDirectoryBundleRoot(this.directory);

  final Directory directory;

  @override
  Future<Uint8List?> read(String relativePath) async {
    try {
      return await _fileFor(relativePath).readAsBytes();
    } on FileSystemException {
      // One `try` rather than an existence check and then a read. Absent is by
      // far the commonest case here -- every launch before the first successful
      // update -- and the check-then-read form both costs a second syscall and
      // leaves a window in which the background refresh commits between them.
      // A file the OS will not hand back for any other reason (a
      // partially-restored backup, a permission change) reads as absent too, so
      // the caller falls back to the bundled assets instead of failing to
      // start.
      return null;
    }
  }

  @override
  Future<void> writeLocaleFile(String relativePath, List<int> bytes) async {
    final File file = _fileFor(relativePath);
    await file.parent.create(recursive: true);
    await file.writeAsBytes(bytes, flush: true);
  }

  @override
  Future<void> writeCacheIndex(List<int> bytes) => _replaceAtomically(cacheIndexObjectName, bytes);

  @override
  Future<void> commitManifest(List<int> bytes) => _replaceAtomically(manifestObjectName, bytes);

  /// Replace a root-level object by writing a sibling and renaming over it.
  ///
  /// `rename` within one directory is atomic on every filesystem Flutter runs
  /// on, so a process killed mid-write leaves the OLD object intact rather than
  /// a truncated one. That matters most for the manifest -- a truncated one is
  /// the single object that would make an otherwise complete cache unreadable
  /// -- and it is free for the index, which is the only other root-level object
  /// and is likewise replaced wholesale rather than edited in place.
  Future<void> _replaceAtomically(String objectName, List<int> bytes) async {
    await directory.create(recursive: true);
    final File temporary = _fileFor('$objectName.tmp');
    await temporary.writeAsBytes(bytes, flush: true);
    await temporary.rename(_fileFor(objectName).path);
  }

  @override
  Future<void> pruneVersionsExcept(int keepVersion) async {
    if (!directory.existsSync()) return;
    final String keep = keepVersion.toString();
    await for (final FileSystemEntity entry in directory.list()) {
      if (entry is! Directory) continue;
      final String name = entry.path.split(Platform.pathSeparator).last;
      // Only plain-integer directories are ours. Anything else in this
      // directory belongs to somebody else and deleting it is not this code's
      // business -- the same rule `store.ts` applies to version prefixes in the
      // bucket.
      if (name == keep || !RegExp(r'^\d+$').hasMatch(name)) continue;
      try {
        await entry.delete(recursive: true);
      } on FileSystemException {
        // Pruning is housekeeping, not correctness: the commit already
        // happened. A directory that will not delete costs disk, not a wrong
        // string, so it must not turn a successful update into a failed one.
      }
    }
  }

  File _fileFor(String relativePath) => File(
    '${directory.path}${Platform.pathSeparator}${relativePath.replaceAll('/', Platform.pathSeparator)}',
  );
}
