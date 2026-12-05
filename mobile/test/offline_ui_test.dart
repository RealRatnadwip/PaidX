import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:paidx_mobile/ui/brand_theme.dart';
import 'package:paidx_mobile/ui/offline_banner.dart';
import 'package:paidx_mobile/ui/offline_overlay.dart';
import 'package:paidx_mobile/ui/splash_view.dart';

void main() {
  Widget wrap(Widget child) {
    return MaterialApp(
      theme: PaidXTheme.dark(),
      home: child,
    );
  }

  group('Offline UI & SplashView widget tests', () {
    testWidgets('OfflineBanner shows message and invokes Retry',
        (tester) async {
      var retried = false;
      await tester.pumpWidget(
        wrap(
          Scaffold(
            body: OfflineBanner(onRetry: () => retried = true),
          ),
        ),
      );

      expect(find.text("You're offline"), findsOneWidget);
      await tester.tap(find.byKey(const Key('offline_banner_retry')));
      await tester.pump();
      expect(retried, isTrue);
    });

    testWidgets('OfflineOverlay shows waiting copy and Retry button',
        (tester) async {
      var retried = false;
      await tester.pumpWidget(
        wrap(
          OfflineOverlay(
            onRetry: () => retried = true,
          ),
        ),
      );

      expect(find.text('No connection'), findsOneWidget);
      await tester.tap(find.byKey(const Key('offline_overlay_retry')));
      await tester.pump();
      expect(retried, isTrue);
    });

    testWidgets('SplashView renders without overflow on compact height',
        (tester) async {
      tester.view.physicalSize = const Size(640, 360);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);

      await tester.pumpWidget(wrap(const SplashView()));
      expect(find.text('PaidX'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });
}
