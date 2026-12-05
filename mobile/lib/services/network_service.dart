import 'dart:async';
import 'dart:io';

import 'package:connectivity_plus/connectivity_plus.dart';

import '../config/app_config.dart';

enum ReachabilityStatus {
  reachable,
  offline,
  serverUnreachable,
  timeout,
  sslError,
}

/// Checks device connectivity via `connectivity_plus` and performs an HTTP
/// `HEAD` reachability probe against [AppConfig.appUrl].
class NetworkService {
  NetworkService({
    Connectivity? connectivity,
  }) : _connectivity = connectivity ?? Connectivity();

  final Connectivity _connectivity;

  /// Stream of online/offline device states.
  Stream<bool> get onConnectivityChanged =>
      _connectivity.onConnectivityChanged.map(_hasActiveTransport);

  /// Returns `true` if the device reports at least one non-`none` transport.
  Future<bool> hasDeviceConnectivity() async {
    final results = await _connectivity.checkConnectivity();
    return _hasActiveTransport(results);
  }

  static bool _hasActiveTransport(List<ConnectivityResult> results) {
    return results.any((r) => r != ConnectivityResult.none);
  }

  /// Performs a device connectivity check followed by an HTTP `HEAD` probe
  /// to [targetUrl] (defaulting to [AppConfig.appUrl]) with a 15s timeout.
  Future<ReachabilityStatus> checkReachability({
    String targetUrl = AppConfig.appUrl,
  }) async {
    final hasTransport = await hasDeviceConnectivity();
    if (!hasTransport) {
      return ReachabilityStatus.offline;
    }

    final uri = Uri.tryParse(targetUrl);
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
      return ReachabilityStatus.serverUnreachable;
    }

    final client = HttpClient()..connectionTimeout = AppConfig.requestTimeout;
    try {
      final request = await client
          .openUrl('HEAD', uri)
          .timeout(AppConfig.requestTimeout);
      request.followRedirects = true;
      request.maxRedirects = 5;
      final response = await request.close().timeout(AppConfig.requestTimeout);
      await response.drain<void>();

      if (response.statusCode >= 500) {
        return ReachabilityStatus.serverUnreachable;
      }
      return ReachabilityStatus.reachable;
    } on TimeoutException {
      return ReachabilityStatus.timeout;
    } on HandshakeException {
      return ReachabilityStatus.sslError;
    } on TlsException {
      return ReachabilityStatus.sslError;
    } on SocketException {
      final stillConnected = await hasDeviceConnectivity();
      return stillConnected
          ? ReachabilityStatus.serverUnreachable
          : ReachabilityStatus.offline;
    } on HttpException {
      return ReachabilityStatus.serverUnreachable;
    } catch (_) {
      return ReachabilityStatus.serverUnreachable;
    } finally {
      client.close(force: true);
    }
  }
}
