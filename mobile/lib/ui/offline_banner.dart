import 'package:flutter/material.dart';

import 'brand_theme.dart';

/// Non-blocking top banner shown when connectivity drops after a page has loaded.
///
/// Preserves WebView state underneath and lets the user keep reading or retry.
class OfflineBanner extends StatelessWidget {
  const OfflineBanner({
    super.key,
    required this.onRetry,
    this.isRetrying = false,
  });

  final VoidCallback onRetry;
  final bool isRetrying;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: PaidXColors.elevated,
      elevation: 2,
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: const BoxDecoration(
          border: Border(
            bottom: BorderSide(color: PaidXColors.border),
          ),
        ),
        child: LayoutBuilder(
          builder: (context, constraints) {
            return Row(
              children: <Widget>[
                const Icon(
                  Icons.wifi_off_rounded,
                  color: PaidXColors.warning,
                  size: 18,
                ),
                const SizedBox(width: 10),
                const Expanded(
                  child: Text(
                    "You're offline",
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: PaidXColors.textPrimary,
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                TextButton(
                  key: const Key('offline_banner_retry'),
                  onPressed: isRetrying ? null : onRetry,
                  style: TextButton.styleFrom(
                    foregroundColor: PaidXColors.cyan,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 6,
                    ),
                    minimumSize: Size.zero,
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                  child: Text(isRetrying ? 'Retrying...' : 'Retry'),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}
