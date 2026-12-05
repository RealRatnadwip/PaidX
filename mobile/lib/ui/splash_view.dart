import 'package:flutter/material.dart';

import 'brand_theme.dart';
import 'paidx_mark.dart';

/// Branded dark splash view shown while pre-flight reachability runs.
///
/// Uses [LayoutBuilder] and [ConstrainedBox] so it adapts cleanly across
/// phones, foldables, and tablets without locking orientation.
class SplashView extends StatelessWidget {
  const SplashView({
    super.key,
    this.statusText = 'Connecting to PaidX...',
  });

  final String statusText;

  @override
  Widget build(BuildContext context) {
    final screenSize = MediaQuery.sizeOf(context);
    final isCompactHeight = screenSize.height < 540;

    return Scaffold(
      backgroundColor: PaidXColors.background,
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) {
            return Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 420),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 24),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: <Widget>[
                      PaidXMark(size: isCompactHeight ? 56 : 72),
                      SizedBox(height: isCompactHeight ? 16 : 24),
                      const Text(
                        'PaidX',
                        style: TextStyle(
                          color: PaidXColors.textPrimary,
                          fontSize: 28,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.5,
                        ),
                      ),
                      const SizedBox(height: 6),
                      const Text(
                        'NON-CUSTODIAL CRYPTO PAYMENTS',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: PaidXColors.primaryDarkBlue,
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          letterSpacing: 1.6,
                        ),
                      ),
                      SizedBox(height: isCompactHeight ? 24 : 36),
                      const SizedBox(
                        width: 24,
                        height: 24,
                        child: CircularProgressIndicator(
                          strokeWidth: 2.5,
                          valueColor: AlwaysStoppedAnimation<Color>(
                            PaidXColors.cyan,
                          ),
                        ),
                      ),
                      const SizedBox(height: 14),
                      Text(
                        statusText,
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          color: PaidXColors.textBody,
                          fontSize: 13,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}
