import 'package:flutter/foundation.dart';

/// Runtime configuration and host security policy for the PaidX mobile app.
///
/// Pure Dart only — safe to import from tests and web widget previews.
abstract final class AppConfig {
  /// Primary entry URL, overridable via `--dart-define=APP_URL=...`.
  static const String appUrl = String.fromEnvironment(
    'APP_URL',
    defaultValue: 'https://paid.cc/app',
  );

  static const String appName = 'PaidX';
  static const String packageId = 'cc.paidx.app';
  static const String appVersion = '1.0.0';

  /// Network & page load timeout (15 seconds per R4).
  static const Duration requestTimeout = Duration(seconds: 15);

  /// Interval between automatic reachability retries while offline.
  static const Duration autoRetryInterval = Duration(seconds: 6);

  /// Hosts permitted to navigate inside the in-app WebView.
  ///
  /// Block explorers (`sepolia.etherscan.io`, `hashscan.io`) and faucets
  /// (`faucet.circle.com`, `cloud.google.com`, `sepoliafaucet.com`,
  /// `portal.hedera.com`) are intentionally excluded so they open externally.
  static const List<String> allowedHosts = <String>[
    'paid.cc',
    'www.paid.cc',
    'console.paidx.cc',
    'paidx.cc',
    'pay.paidx.cc',
    'pzsholmpzganlpmmgyrv.supabase.co',
    'mcp-paidx.onrender.com',
  ];

  /// Custom URI schemes for external mobile wallet deep links.
  static const List<String> walletSchemes = <String>[
    'metamask',
    'wc',
  ];

  /// Universal-link hosts that must hand off to an external wallet app.
  static const List<String> walletUniversalHosts = <String>[
    'metamask.app.link',
  ];

  /// Returns `true` when [uri] is a wallet deep link or universal link.
  static bool isWalletDeepLink(Uri uri) {
    final scheme = uri.scheme.toLowerCase();
    if (walletSchemes.contains(scheme)) {
      return true;
    }
    if (scheme == 'https' &&
        walletUniversalHosts.contains(uri.host.toLowerCase())) {
      return true;
    }
    return false;
  }

  /// Returns `true` when [uri] is an HTTPS URL on an allowed in-app host
  /// (or localhost in non-release builds when `APP_URL` targets localhost).
  static bool isAllowedInAppUri(Uri uri) {
    final scheme = uri.scheme.toLowerCase();
    final host = uri.host.toLowerCase();

    if (!kReleaseMode &&
        scheme == 'http' &&
        (host == 'localhost' || host == '127.0.0.1' || host == '10.0.2.2')) {
      final configured = Uri.tryParse(appUrl);
      if (configured != null && configured.host.toLowerCase() == host) {
        return true;
      }
    }

    if (scheme != 'https') {
      return false;
    }

    if (allowedHosts.contains(host)) {
      return true;
    }

    // Allow configured APP_URL host if overridden at build time via --dart-define.
    final configured = Uri.tryParse(appUrl);
    if (configured != null &&
        configured.scheme.toLowerCase() == 'https' &&
        configured.host.toLowerCase() == host &&
        host.isNotEmpty) {
      return true;
    }

    return false;
  }
}
