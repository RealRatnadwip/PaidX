import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:paidx_mobile/ui/brand_theme.dart';
import 'package:paidx_mobile/ui/error_screen.dart';

void main() {
  Widget wrap(Widget child) {
    return MaterialApp(
      theme: PaidXTheme.dark(),
      home: child,
    );
  }

  group('ErrorScreen widget tests', () {
    testWidgets('renders offline copy and triggers Retry', (tester) async {
      var retried = false;
      await tester.pumpWidget(
        wrap(
          ErrorScreen(
            kind: AppErrorKind.offline,
            onRetry: () => retried = true,
          ),
        ),
      );

      expect(find.text('No connection'), findsOneWidget);
      expect(find.byKey(const Key('error_retry_button')), findsOneWidget);
      expect(find.byKey(const Key('error_back_button')), findsNothing);

      await tester.tap(find.byKey(const Key('error_retry_button')));
      await tester.pump();
      expect(retried, isTrue);
    });

    testWidgets('renders server unreachable 5xx copy and Back button',
        (tester) async {
      var backed = false;
      await tester.pumpWidget(
        wrap(
          ErrorScreen(
            kind: AppErrorKind.serverUnreachable,
            onRetry: () {},
            canGoBack: true,
            onBack: () => backed = true,
          ),
        ),
      );

      expect(find.text("Can't reach PaidX right now"), findsOneWidget);
      expect(find.byKey(const Key('error_back_button')), findsOneWidget);

      await tester.tap(find.byKey(const Key('error_back_button')));
      await tester.pump();
      expect(backed, isTrue);
    });

    testWidgets('renders timeout and SSL error copy with loading state',
        (tester) async {
      await tester.pumpWidget(
        wrap(
          ErrorScreen(
            kind: AppErrorKind.timeout,
            isRetrying: true,
            onRetry: () {},
          ),
        ),
      );
      expect(find.text('Taking too long'), findsOneWidget);
      expect(find.text('Checking connection...'), findsOneWidget);

      await tester.pumpWidget(
        wrap(
          ErrorScreen(
            kind: AppErrorKind.sslError,
            onRetry: () {},
          ),
        ),
      );
      expect(find.text('Secure connection blocked'), findsOneWidget);
    });

    testWidgets('adapts cleanly on phone (360x800) and wide (800x600) windows',
        (tester) async {
      tester.view.physicalSize = const Size(360, 800);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);

      await tester.pumpWidget(
        wrap(ErrorScreen(kind: AppErrorKind.offline, onRetry: () {})),
      );
      expect(tester.takeException(), isNull);

      tester.view.physicalSize = const Size(800, 600);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    });
  });
}
