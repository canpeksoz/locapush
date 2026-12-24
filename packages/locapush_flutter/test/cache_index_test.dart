/// The cache index on its own: what it writes, and what it refuses to break on.
///
/// Rule 4 is proved in `updater_test.dart`, against the network. This file
/// covers the one thing that file cannot: that every way an index can be
/// unreadable lands on "carry nothing forward" rather than on an exception,
/// because the caller is an update path that must still complete.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

import 'support/fakes.dart';

void main() {
  test('round-trips through its own bytes, locales sorted', () {
    // Three locales, given in an order that is neither sorted nor its reverse,
    // so that "sorted" is the only ordering this can pass with: two entries
    // would let a reversal masquerade as a sort. Stable bytes are what make a
    // diff of a device's cache directory readable in a bug report.
    const LocapushCacheIndex index = LocapushCacheIndex(
      version: 13,
      paths: <String, String>{'tr': '13/tr.json', 'ar': '13/ar.json', 'en': '13/en.json'},
    );

    expect(
      utf8.decode(index.encode()),
      '{"version":13,"locales":{"ar":"13/ar.json","en":"13/en.json","tr":"13/tr.json"}}',
    );
    final LocapushCacheIndex read = LocapushCacheIndex.parse(index.encode());
    expect(read.version, 13);
    expect(read.paths, index.paths);
  });

  test('an absent index reads as version zero and nothing cached', () async {
    final LocapushCacheIndex index = await readCacheIndexFrom(MemoryBundleRoot());
    expect(index.version, 0);
    expect(index.paths, isEmpty);
  });

  test('every unreadable shape reads as empty rather than throwing', () {
    // A device's cache file, on a filesystem that has had months to damage it.
    // Each of these costs one download; an exception would cost the update.
    for (final String body in <String>[
      '',
      '{',
      'null',
      '[]',
      '<html>',
      '{"version":"13","locales":{}}', // version written as a string
      '{"version":13}', // no locales at all
      '{"locales":{"tr":"13/tr.json"}}', // no version
    ]) {
      final LocapushCacheIndex index = LocapushCacheIndex.parse(utf8.encode(body));
      expect(index.version, 0, reason: body);
      expect(index.paths, isEmpty, reason: body);
    }
  });

  test('a truncated UTF-8 sequence reads as empty, not as a crash', () {
    // Half of a Turkish character, which is what a write interrupted by a dead
    // battery leaves behind on a root that is not replaced by rename.
    expect(LocapushCacheIndex.parse(Uint8List.fromList(<int>[0x7b, 0xc3])).version, 0);
  });

  test('an entry that is not a path is dropped, and the rest survive', () {
    // Partial trust, not all-or-nothing: an index a future SDK wrote with a
    // richer entry shape still tells this one where the locales it recognises
    // are, and the ones it does not are simply downloaded.
    final LocapushCacheIndex index = LocapushCacheIndex.parse(
      utf8.encode(
        '{"version":13,"locales":{"tr":"13/tr.json","en":"","de":{"path":"13/de.json"}}}',
      ),
    );
    expect(index.version, 13);
    expect(index.paths, <String, String>{'tr': '13/tr.json'});
  });
}
