import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:flutter_native_splash/flutter_native_splash.dart';

import 'config/app_config.dart';
import 'screens/webview_shell_screen.dart';
import 'ui/brand_theme.dart';

Future<void> main() async {
  final widgetsBinding = WidgetsFlutterBinding.ensureInitialized();
  FlutterNativeSplash.preserve(widgetsBinding: widgetsBinding);

  await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      statusBarIconBrightness: Brightness.light,
      statusBarBrightness: Brightness.dark,
      systemNavigationBarColor: PaidXColors.background,
      systemNavigationBarIconBrightness: Brightness.light,
    ),
  );

  if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
    try {
      await InAppWebViewController.setWebContentsDebuggingEnabled(!kReleaseMode);
    } catch (_) {}
  }

  runApp(const PaidXApp());
}

class PaidXApp extends StatelessWidget {
  const PaidXApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: AppConfig.appName,
      debugShowCheckedModeBanner: false,
      themeMode: ThemeMode.dark,
      darkTheme: PaidXTheme.dark(),
      theme: PaidXTheme.dark(),
      home: const WebViewShellScreen(),
    );
  }
}
