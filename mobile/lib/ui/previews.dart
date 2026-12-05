import 'package:flutter/material.dart';
import 'package:flutter/widget_previews.dart';

import 'brand_theme.dart';
import 'error_screen.dart';
import 'offline_banner.dart';
import 'offline_overlay.dart';
import 'splash_view.dart';

/// Custom [PreviewThemeData] applying the PaidX dark palette to widget previews.
final class PaidXPreviewThemeData extends PreviewThemeData {
  const PaidXPreviewThemeData();

  @override
  Widget apply(BuildContext context, Widget child) {
    return Theme(
      data: PaidXTheme.dark(),
      child: child,
    );
  }
}

PreviewThemeData paidXPreviewThemeBuilder() => const PaidXPreviewThemeData();

void _noop() {}

@Preview(
  name: 'Splash View (Phone)',
  group: 'PaidX UI',
  size: Size(390, 844),
  theme: paidXPreviewThemeBuilder,
)
Widget splashViewPreview() => const SplashView();

@Preview(
  name: 'Error - Offline (Phone)',
  group: 'PaidX Errors',
  size: Size(390, 844),
  theme: paidXPreviewThemeBuilder,
)
Widget offlineErrorPreview() => const ErrorScreen(
      kind: AppErrorKind.offline,
      onRetry: _noop,
    );

@Preview(
  name: 'Error - Server 5xx (Phone)',
  group: 'PaidX Errors',
  size: Size(390, 844),
  theme: paidXPreviewThemeBuilder,
)
Widget serverUnreachableErrorPreview() => const ErrorScreen(
      kind: AppErrorKind.serverUnreachable,
      onRetry: _noop,
      canGoBack: true,
      onBack: _noop,
    );

@Preview(
  name: 'Error - Timeout (Tablet / Landscape)',
  group: 'PaidX Errors',
  size: Size(720, 500),
  theme: paidXPreviewThemeBuilder,
)
Widget timeoutErrorWidePreview() => const ErrorScreen(
      kind: AppErrorKind.timeout,
      onRetry: _noop,
    );

@Preview(
  name: 'Error - SSL Blocked (Phone)',
  group: 'PaidX Errors',
  size: Size(390, 844),
  theme: paidXPreviewThemeBuilder,
)
Widget sslErrorPreview() => const ErrorScreen(
      kind: AppErrorKind.sslError,
      onRetry: _noop,
    );

@Preview(
  name: 'Offline Banner',
  group: 'PaidX Offline',
  size: Size(390, 64),
  theme: paidXPreviewThemeBuilder,
)
Widget offlineBannerPreview() => const OfflineBanner(onRetry: _noop);

@Preview(
  name: 'Offline Overlay',
  group: 'PaidX Offline',
  size: Size(390, 844),
  theme: paidXPreviewThemeBuilder,
)
Widget offlineOverlayPreview() => const OfflineOverlay(onRetry: _noop);
