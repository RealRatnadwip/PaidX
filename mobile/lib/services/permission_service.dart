import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// Requests native runtime permissions without adding extra plugin dependencies.
class PermissionService {
  static const MethodChannel _channel =
      MethodChannel('cc.paidx.app/permissions');

  static Future<bool> _requestPermission(String method) async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) {
      return true;
    }
    try {
      final granted = await _channel.invokeMethod<bool>(method);
      return granted ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  /// Ensures Android runtime `CAMERA` permission is granted before granting
  /// WebView `getUserMedia` camera access.
  static Future<bool> requestCameraPermission() =>
      _requestPermission('requestCamera');

  /// Ensures Android 13+ `POST_NOTIFICATIONS` permission is granted for
  /// payment popups and alerts.
  static Future<bool> requestNotificationPermission() =>
      _requestPermission('requestNotification');

  /// Ensures Android storage / media image permission is granted for saving
  /// QR code images.
  static Future<bool> requestStoragePermission() =>
      _requestPermission('requestStorage');

  /// Saves a base64 `data:image/...` URL (such as a QR code) to the device
  /// Pictures directory.
  static Future<bool> saveDataImage(String dataUrl, {String? filename}) async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) {
      return false;
    }
    try {
      final saved = await _channel.invokeMethod<bool>('saveDataImage', <String, String?>{
        'dataUrl': dataUrl,
        'filename': filename,
      });
      return saved ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }
}
