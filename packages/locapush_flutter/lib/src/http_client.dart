/// The one place this package touches the network, behind a seam.
///
/// Every test in this package drives the real fetch, verify and commit code
/// with fake BYTES rather than a mocked-out update path -- so the hash check,
/// the version comparison and the write ordering are all executed by the tests
/// that claim to cover them. Nothing in `test/` opens a socket.
library;

import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:meta/meta.dart';

/// What the SDK needs back from a GET: the status and the raw bytes.
///
/// Bytes, not a decoded string, because the manifest hash is computed over the
/// bytes as they arrived -- see `bundleHash` in `wire.dart`.
@immutable
class LocapushHttpResponse {
  const LocapushHttpResponse({required this.statusCode, required this.bodyBytes});

  final int statusCode;
  final Uint8List bodyBytes;

  bool get isOk => statusCode >= 200 && statusCode < 300;
}

/// The injectable HTTP seam.
abstract class LocapushHttpClient {
  /// GET [url]. Implementations may throw; the updater treats any throw as
  /// "unreachable", which is the same outcome as a 5xx and is never fatal.
  Future<LocapushHttpResponse> get(Uri url);

  void close();
}

/// The production client, over `package:http`.
class LocapushDefaultHttpClient implements LocapushHttpClient {
  LocapushDefaultHttpClient({http.Client? inner}) : _inner = inner ?? http.Client();

  final http.Client _inner;

  @override
  Future<LocapushHttpResponse> get(Uri url) async {
    // No conditional-request headers. The manifest carries `max-age=60` and the
    // locale files `immutable` for a year (`bundle.ts`), so the transport's own
    // caching already does this correctly, and an ETag the SDK managed itself
    // would be a second, weaker copy of a policy the publisher already set.
    final http.Response response = await _inner.get(url);
    return LocapushHttpResponse(statusCode: response.statusCode, bodyBytes: response.bodyBytes);
  }

  @override
  void close() => _inner.close();
}
