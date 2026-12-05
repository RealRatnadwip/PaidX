import 'package:flutter/material.dart';

import 'brand_theme.dart';

/// Full-screen overlay shown when connectivity drops before any page is loaded.
///
/// Keeps the underlying WebView mounted to preserve state and auto-dismisses
/// as soon as connectivity + reachability recover.
class OfflineOverlay extends StatelessWidget {
  const OfflineOverlay({
    super.key,
    required this.onRetry,
    this.isRetrying = false,
  });

  final VoidCallback onRetry;
  final bool isRetrying;

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      color: PaidXColors.background.withAlpha(242),
      child: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Container(
                padding: const EdgeInsets.all(26),
                decoration: BoxDecoration(
                  color: PaidXColors.surface,
                  borderRadius: BorderRadius.circular(24),
                  border: Border.all(color: PaidXColors.border),
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: <Widget>[
                    Container(
                      width: 60,
                      height: 60,
                      decoration: BoxDecoration(
                        color: PaidXColors.warning.withAlpha(30),
                        borderRadius: BorderRadius.circular(18),
                      ),
                      child: const Icon(
                        Icons.wifi_off_rounded,
                        color: PaidXColors.warning,
                        size: 30,
                      ),
                    ),
                    const SizedBox(height: 18),
                    const Text(
                      'No connection',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: PaidXColors.textPrimary,
                        fontSize: 20,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'Waiting for your connection to return. PaidX will automatically resume.',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: PaidXColors.textBody,
                        fontSize: 13,
                        height: 1.45,
                      ),
                    ),
                    const SizedBox(height: 22),
                    SizedBox(
                      width: double.infinity,
                      child: ElevatedButton.icon(
                        key: const Key('offline_overlay_retry'),
                        onPressed: isRetrying ? null : onRetry,
                        icon: isRetrying
                            ? const SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  valueColor: AlwaysStoppedAnimation<Color>(
                                    Colors.white,
                                  ),
                                ),
                              )
                            : const Icon(Icons.refresh_rounded, size: 18),
                        label: Text(isRetrying ? 'Reconnecting...' : 'Retry now'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
