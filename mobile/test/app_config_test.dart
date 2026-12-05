import 'package:flutter_test/flutter_test.dart';
import 'package:paidx_mobile/config/app_config.dart';

void main() {
  group('AppConfig host and deep-link policies', () {
    test('defaults APP_URL to https://paid.cc/app', () {
      expect(AppConfig.appUrl, 'https://paid.cc/app');
    });

    test('allows primary PaidX, Supabase, and MCP HTTPS hosts in-app', () {
      expect(
        AppConfig.isAllowedInAppUri(Uri.parse('https://paid.cc/app')),
        isTrue,
      );
      expect(
        AppConfig.isAllowedInAppUri(Uri.parse('https://www.paid.cc/app')),
        isTrue,
      );
      expect(
        AppConfig.isAllowedInAppUri(
          Uri.parse('https://console.paidx.cc/dashboard'),
        ),
        isTrue,
      );
      expect(
        AppConfig.isAllowedInAppUri(Uri.parse('https://paidx.cc')),
        isTrue,
      );
      expect(
        AppConfig.isAllowedInAppUri(Uri.parse('https://pay.paidx.cc/tx')),
        isTrue,
      );
      expect(
        AppConfig.isAllowedInAppUri(
          Uri.parse('https://pzsholmpzganlpmmgyrv.supabase.co/auth/v1/verify'),
        ),
        isTrue,
      );
      expect(
        AppConfig.isAllowedInAppUri(
          Uri.parse('https://mcp-paidx.onrender.com/mcp'),
        ),
        isTrue,
      );
    });

    test('rejects cleartext HTTP and external explorers/faucets', () {
      expect(
        AppConfig.isAllowedInAppUri(Uri.parse('http://paid.cc/app')),
        isFalse,
      );
      expect(
        AppConfig.isAllowedInAppUri(
          Uri.parse('https://sepolia.etherscan.io/tx/0x123'),
        ),
        isFalse,
      );
      expect(
        AppConfig.isAllowedInAppUri(
          Uri.parse('https://hashscan.io/testnet/transaction/0.0.1'),
        ),
        isFalse,
      );
      expect(
        AppConfig.isAllowedInAppUri(Uri.parse('https://faucet.circle.com')),
        isFalse,
      );
    });

    test('detects MetaMask and WalletConnect deep links', () {
      expect(
        AppConfig.isWalletDeepLink(Uri.parse('metamask://wc?uri=abc')),
        isTrue,
      );
      expect(
        AppConfig.isWalletDeepLink(
          Uri.parse('wc:00e46b69@2?relay-protocol=irn'),
        ),
        isTrue,
      );
      expect(
        AppConfig.isWalletDeepLink(
          Uri.parse('https://metamask.app.link/wc?uri=abc'),
        ),
        isTrue,
      );
      expect(
        AppConfig.isWalletDeepLink(Uri.parse('https://paid.cc/app')),
        isFalse,
      );
    });
  });
}
