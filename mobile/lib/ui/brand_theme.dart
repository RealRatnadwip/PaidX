import 'package:flutter/material.dart';

/// PaidX dark-first visual palette matching `dashboard/tailwind.config.ts`.
///
/// Pure Flutter UI constants — no `dart:io` or native plugin imports.
abstract final class PaidXColors {
  static const Color background = Color(0xFF050B1B);
  static const Color surface = Color(0xFF09152D);
  static const Color elevated = Color(0xFF101F3B);
  static const Color primary = Color(0xFF1749F5);
  static const Color primaryDarkBlue = Color(0xFF5B8EFF);
  static const Color cyan = Color(0xFF19D9F2);
  static const Color textPrimary = Color(0xFFF5F8FF);
  static const Color textBody = Color(0xFFA9B9D5);
  static const Color textMuted = Color(0xFF7184A6);
  static const Color border = Color(0x1AFFFFFF);
  static const Color success = Color(0xFF10B981);
  static const Color danger = Color(0xFFEF4444);
  static const Color warning = Color(0xFFF59E0B);
}

abstract final class PaidXTheme {
  static ThemeData dark() {
    const colorScheme = ColorScheme.dark(
      primary: PaidXColors.primary,
      onPrimary: Colors.white,
      secondary: PaidXColors.cyan,
      onSecondary: PaidXColors.background,
      surface: PaidXColors.surface,
      onSurface: PaidXColors.textPrimary,
      error: PaidXColors.danger,
      onError: Colors.white,
    );

    return ThemeData(
      useMaterial3: true,
      brightness: Brightness.dark,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: PaidXColors.background,
      canvasColor: PaidXColors.background,
      cardColor: PaidXColors.surface,
      dividerColor: PaidXColors.border,
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: PaidXColors.primary,
          foregroundColor: Colors.white,
          minimumSize: const Size(0, 48),
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
          textStyle: const TextStyle(
            fontWeight: FontWeight.w600,
            fontSize: 15,
          ),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: PaidXColors.textPrimary,
          side: const BorderSide(color: PaidXColors.border),
          minimumSize: const Size(0, 48),
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
        ),
      ),
    );
  }
}
