# PaidX Mobile (Flutter WebView Wrapper)

Production-ready, Android-first (iOS-compatible) Flutter WebView application for **PaidX Console**.

## Architecture & Assumptions

- **Default Entry URL (`APP_URL`)**: Defaults to `https://paid.cc/app`, overridable at build time with `--dart-define=APP_URL=https://console.paidx.cc` (or `http://10.0.2.2:3000` in debug builds for local Android emulator testing).
- **Domain Assumption**: In the PaidX web repository (`dashboard/`), production references `console.paidx.cc` and `paidx.cc`, whereas the mobile spec targets `https://paid.cc/app`. Both `paid.cc`/`www.paid.cc` and `console.paidx.cc`/`paidx.cc`/`pay.paidx.cc` (plus Supabase `pzsholmpzganlpmmgyrv.supabase.co` and MCP `mcp-paidx.onrender.com`) are included in `AppConfig.allowedHosts` so auth and redirects stay in-app.
- **External Links**: Block explorers (`sepolia.etherscan.io`, `hashscan.io`) and faucets (`faucet.circle.com`, `cloud.google.com`, `sepoliafaucet.com`, `portal.hedera.com`) are intentionally excluded from `allowedHosts` so they launch in the system browser.
- **Wallet Deep Links**: `metamask://`, `wc:`, and `https://metamask.app.link` are intercepted and launched externally via `url_launcher`, and the WebView resumes without reloading when returning to the app.
- **JS Bridge (`window.flutter_inappwebview.callHandler`)**:
  - `nfcRead`: Reads NFC tag UIDs via `nfc_manager` (`{ ok, uid }` or `{ ok, error }`).
  - `share`: Invokes Android `ACTION_SEND` chooser (with `mailto:` fallback).
  - `haptic`: Triggers native `HapticFeedback` (`light`, `medium`, `heavy`, `selection`).
- **Previews & Pure UI Decoupling**: All pure UI widgets (`SplashView`, `ErrorScreen`, `OfflineBanner`, `OfflineOverlay`) are strictly decoupled from `dart:io`, `dart:ffi`, and native plugins so `@Preview` annotations in `lib/ui/previews.dart` compile cleanly in Flutter Widget Previewer (Web).

## Keystore Creation & Release Signing (Android)

1. Generate a release upload keystore (JDK `keytool`):
   ```powershell
   keytool -genkey -v -keystore android/paidx-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias paidx
   ```
2. Create `mobile/android/key.properties` (never commit this file or `.jks` to git):
   ```properties
   storePassword=YOUR_STORE_PASSWORD
   keyPassword=YOUR_KEY_PASSWORD
   keyAlias=paidx
   storeFile=paidx-release.jks
   ```
3. `android/app/build.gradle` automatically picks up `android/key.properties` for `release` builds.

## Build & Verification Commands

```powershell
cd mobile
flutter pub get
flutter analyze
flutter test
flutter build apk --release --split-per-abi
# Optional custom URL:
# flutter build apk --release --split-per-abi --dart-define=APP_URL=https://console.paidx.cc
```

## Manual QA Checklist

- [ ] **Login persistence after restart**: Sign in via `/auth`, force-close the app, reopen, and verify Supabase session (`localStorage` + cookies) stays authenticated.
- [ ] **Back button behavior**: Navigate into `/dashboard/send` -> `/dashboard/cards`; press Android Back to step back through WebView history; press Back at root to confirm the "Exit PaidX?" prompt.
- [ ] **Wallet deep link round-trip**: Trigger a `metamask://`, `wc:`, or `https://metamask.app.link` link; verify MetaMask opens externally and returning to PaidX resumes without reloading the page.
- [ ] **Camera & file upload**: Open QR Scanner on `/dashboard/send`, grant Camera permission (`getUserMedia`), and test `<input type="file">` image upload.
- [ ] **Airplane mode at launch**: Enable Airplane Mode before launching; verify `SplashView` transitions directly to the native "No connection" screen without loading WebView.
- [ ] **Mid-session offline & recovery**: Disable Wi-Fi/data while on `/dashboard`; verify the non-blocking "You're offline" banner appears, WebView state is preserved, and re-enabling network auto-dismisses the banner.
- [ ] **Weak network / timeout**: Throttle network so load exceeds 15s; verify "Taking too long" screen with Retry and pull-to-refresh.
- [ ] **Server unreachable / 5xx**: Point `--dart-define=APP_URL` to a 502/unreachable endpoint; verify "Can't reach PaidX right now" screen and Retry recovery.
