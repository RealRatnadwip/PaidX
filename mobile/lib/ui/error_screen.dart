import 'package:flutter/material.dart';

import 'brand_theme.dart';
import 'paidx_mark.dart';

enum AppErrorKind {
  offline,
  serverUnreachable,
  timeout,
  sslError,
}

/// Branded native error screen with pull-to-refresh, Retry, and optional Back.
///
/// Pure Flutter UI with no `dart:io` or native plugin imports so it compiles
/// cleanly in Web widget previews and `flutter_test`.
class ErrorScreen extends StatelessWidget {
  const ErrorScreen({
    super.key,
    required this.kind,
    required this.onRetry,
    this.isRetrying = false,
    this.canGoBack = false,
    this.onBack,
  });

  final AppErrorKind kind;
  final VoidCallback onRetry;
  final bool isRetrying;
  final bool canGoBack;
  final VoidCallback? onBack;

  static const double _wideLayoutBreakpoint = 600.0;

  @override
  Widget build(BuildContext context) {
    final spec = _specFor(kind);

    return Scaffold(
      backgroundColor: PaidXColors.background,
      body: SafeArea(
        child: RefreshIndicator(
          color: PaidXColors.cyan,
          backgroundColor: PaidXColors.surface,
          onRefresh: () async => onRetry(),
          child: LayoutBuilder(
            builder: (context, constraints) {
              final isWide = constraints.maxWidth > _wideLayoutBreakpoint;
              return SingleChildScrollView(
                physics: const AlwaysScrollableScrollPhysics(),
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: constraints.maxHeight),
                  child: Center(
                    child: ConstrainedBox(
                      constraints: BoxConstraints(
                        maxWidth: isWide ? 640 : 440,
                      ),
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Container(
                          padding: const EdgeInsets.all(28),
                          decoration: BoxDecoration(
                            color: PaidXColors.surface,
                            borderRadius: BorderRadius.circular(24),
                            border: Border.all(color: PaidXColors.border),
                          ),
                          child: isWide
                              ? Row(
                                  children: <Widget>[
                                    _ErrorGlyph(spec: spec),
                                    const SizedBox(width: 24),
                                    Expanded(child: _buildBody(spec)),
                                  ],
                                )
                              : Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: <Widget>[
                                    const PaidXMark(size: 40),
                                    const SizedBox(height: 20),
                                    _ErrorGlyph(spec: spec),
                                    const SizedBox(height: 20),
                                    _buildBody(spec),
                                  ],
                                ),
                        ),
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ),
    );
  }

  Widget _buildBody(_ErrorSpec spec) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        Text(
          spec.title,
          textAlign: TextAlign.center,
          style: const TextStyle(
            color: PaidXColors.textPrimary,
            fontSize: 22,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.3,
          ),
        ),
        const SizedBox(height: 10),
        Text(
          spec.message,
          textAlign: TextAlign.center,
          style: const TextStyle(
            color: PaidXColors.textBody,
            fontSize: 14,
            height: 1.45,
          ),
        ),
        const SizedBox(height: 24),
        ElevatedButton.icon(
          key: const Key('error_retry_button'),
          onPressed: isRetrying ? null : onRetry,
          icon: isRetrying
              ? const SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    valueColor: AlwaysStoppedAnimation<Color>(Colors.white),
                  ),
                )
              : const Icon(Icons.refresh_rounded, size: 20),
          label: Text(isRetrying ? 'Checking connection...' : 'Retry'),
        ),
        if (canGoBack && onBack != null) ...<Widget>[
          const SizedBox(height: 10),
          OutlinedButton.icon(
            key: const Key('error_back_button'),
            onPressed: onBack,
            icon: const Icon(Icons.arrow_back_rounded, size: 18),
            label: const Text('Go Back'),
          ),
        ],
        const SizedBox(height: 12),
        const Text(
          'Pull down to refresh',
          textAlign: TextAlign.center,
          style: TextStyle(
            color: PaidXColors.textMuted,
            fontSize: 12,
          ),
        ),
      ],
    );
  }

  _ErrorSpec _specFor(AppErrorKind kind) {
    switch (kind) {
      case AppErrorKind.offline:
        return const _ErrorSpec(
          icon: Icons.wifi_off_rounded,
          accent: PaidXColors.warning,
          title: 'No connection',
          message:
              'Check your Wi-Fi or mobile data connection and try again to open PaidX.',
        );
      case AppErrorKind.serverUnreachable:
        return const _ErrorSpec(
          icon: Icons.cloud_off_rounded,
          accent: PaidXColors.danger,
          title: "Can't reach PaidX right now",
          message:
              'The PaidX service is temporarily unavailable. Your session is safe — please retry in a moment.',
        );
      case AppErrorKind.timeout:
        return const _ErrorSpec(
          icon: Icons.hourglass_bottom_rounded,
          accent: PaidXColors.cyan,
          title: 'Taking too long',
          message:
              'Your network is responding slowly. Move to a stronger signal or tap Retry.',
        );
      case AppErrorKind.sslError:
        return const _ErrorSpec(
          icon: Icons.gpp_bad_rounded,
          accent: PaidXColors.danger,
          title: 'Secure connection blocked',
          message:
              'PaidX could not verify a trusted HTTPS certificate on this network. Switch networks and retry.',
        );
    }
  }
}

class _ErrorGlyph extends StatelessWidget {
  const _ErrorGlyph({required this.spec});

  final _ErrorSpec spec;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 68,
      height: 68,
      decoration: BoxDecoration(
        color: spec.accent.withAlpha(30),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: spec.accent.withAlpha(90)),
      ),
      child: Icon(
        spec.icon,
        color: spec.accent,
        size: 34,
      ),
    );
  }
}

class _ErrorSpec {
  const _ErrorSpec({
    required this.icon,
    required this.accent,
    required this.title,
    required this.message,
  });

  final IconData icon;
  final Color accent;
  final String title;
  final String message;
}
