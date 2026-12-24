/// The bundled assets: a read-only bundle root inside the app binary.
library;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'bundle_root.dart';

/// A bundle root over Flutter's asset bundle, rooted at `bundledAssetsPath`.
///
/// This is what makes the very first launch work with no network -- the reason
/// `bundledAssetsPath` is a REQUIRED parameter of `Locapush.init`.
class LocapushAssetBundleRoot extends LocapushBundleRoot {
  LocapushAssetBundleRoot(String assetsPath, {AssetBundle? bundle})
    : _prefix = _trimTrailingSlashes(assetsPath),
      _bundle = bundle ?? rootBundle;

  final String _prefix;
  final AssetBundle _bundle;

  @override
  Future<Uint8List?> read(String relativePath) async {
    final String key = _prefix.isEmpty ? relativePath : '$_prefix/$relativePath';
    try {
      final ByteData data = await _bundle.load(key);
      return data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes);
    } on FlutterError {
      // `AssetBundle.load` throws a FlutterError for an asset that is not in
      // the manifest, which is exactly the "developer has not run
      // fetch_bundled_assets yet" case. It reads as absent so the app still
      // starts; the missing assets are reported once, loudly, in debug only,
      // because in release this is a silent degradation to key names and a
      // crash would be worse.
      assert(() {
        debugPrint(
          'locapush_flutter: bundled asset "$key" is missing. Run '
          '`dart run locapush_flutter:fetch_bundled_assets` and declare the '
          'directory in pubspec.yaml.',
        );
        return true;
      }());
      return null;
    }
  }

  static String _trimTrailingSlashes(String value) {
    var trimmed = value;
    while (trimmed.endsWith('/')) {
      trimmed = trimmed.substring(0, trimmed.length - 1);
    }
    return trimmed;
  }
}
