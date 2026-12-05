import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:nfc_manager/nfc_manager.dart';
import 'package:url_launcher/url_launcher.dart';

/// Exposes native `flutter_inappwebview` JS handlers (`nfcRead`, `share`,
/// `haptic`) to `window.flutter_inappwebview.callHandler(...)`.
abstract final class PaidXJsBridge {
  static const MethodChannel _shareChannel =
      MethodChannel('cc.paidx.app/share');

  static void registerHandlers(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'nfcRead',
      callback: (_) => _handleNfcRead(),
    );
    controller.addJavaScriptHandler(
      handlerName: 'share',
      callback: _handleShare,
    );
    controller.addJavaScriptHandler(
      handlerName: 'haptic',
      callback: _handleHaptic,
    );
  }

  static Future<Map<String, dynamic>> _handleNfcRead() async {
    try {
      final available = await NfcManager.instance.isAvailable();
      if (!available) {
        return <String, dynamic>{
          'ok': false,
          'error': 'NFC is unavailable or disabled on this device.',
        };
      }

      final completer = Completer<Map<String, dynamic>>();
      final timer = Timer(const Duration(seconds: 12), () async {
        if (!completer.isCompleted) {
          await _safeStopNfc();
          completer.complete(<String, dynamic>{
            'ok': false,
            'error': 'NFC scan timed out. Hold your card near the device.',
          });
        }
      });

      await NfcManager.instance.startSession(
        onDiscovered: (NfcTag tag) async {
          try {
            final uid = extractNfcUidHex(tag.data);
            await _safeStopNfc();
            timer.cancel();
            if (!completer.isCompleted) {
              if (uid != null) {
                completer.complete(<String, dynamic>{
                  'ok': true,
                  'uid': uid,
                });
              } else {
                completer.complete(<String, dynamic>{
                  'ok': false,
                  'error': 'Could not extract UID from NFC tag.',
                });
              }
            }
          } catch (err) {
            await _safeStopNfc();
            timer.cancel();
            if (!completer.isCompleted) {
              completer.complete(<String, dynamic>{
                'ok': false,
                'error': err.toString(),
              });
            }
          }
        },
        onError: (NfcError error) async {
          timer.cancel();
          if (!completer.isCompleted) {
            completer.complete(<String, dynamic>{
              'ok': false,
              'error': error.message,
            });
          }
        },
      );

      return await completer.future;
    } catch (err) {
      await _safeStopNfc();
      return <String, dynamic>{
        'ok': false,
        'error': err.toString(),
      };
    }
  }

  static Future<void> _safeStopNfc() async {
    try {
      await NfcManager.instance.stopSession();
    } catch (_) {}
  }

  /// Extracts a colon-delimited uppercase hex UID from `tag.data`.
  static String? extractNfcUidHex(Map<String, dynamic> rawData) {
    final techKeys = <String>[
      'nfca',
      'mifareultralight',
      'iso14443',
      'iso15693',
      'isodep',
    ];
    List<int>? identifierBytes;

    for (final key in techKeys) {
      final entry = rawData[key];
      if (entry is Map && entry['identifier'] is List) {
        identifierBytes = (entry['identifier'] as List).cast<int>();
        break;
      }
    }

    if (identifierBytes == null && rawData['id'] is List) {
      identifierBytes = (rawData['id'] as List).cast<int>();
    }

    if (identifierBytes == null || identifierBytes.isEmpty) {
      return null;
    }

    return identifierBytes
        .map((b) => b.toRadixString(16).padLeft(2, '0'))
        .join(':')
        .toUpperCase();
  }

  static Future<Map<String, dynamic>> _handleShare(
    List<dynamic> arguments,
  ) async {
    String title = 'PaidX';
    String text = '';
    String url = '';

    if (arguments.isNotEmpty) {
      final first = arguments.first;
      if (first is Map) {
        title = (first['title'] ?? title).toString();
        text = (first['text'] ?? '').toString();
        url = (first['url'] ?? '').toString();
      } else if (first != null) {
        text = first.toString();
      }
    }

    final combined = <String>[
      if (text.isNotEmpty) text,
      if (url.isNotEmpty) url,
    ].join('\n');

    if (combined.isEmpty) {
      return <String, dynamic>{'ok': false, 'error': 'Nothing to share.'};
    }

    if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
      try {
        final shared = await _shareChannel.invokeMethod<bool>(
          'shareText',
          <String, String>{
            'title': title,
            'text': combined,
          },
        );
        return <String, dynamic>{'ok': shared ?? true};
      } on MissingPluginException {
        // Fall through to mailto fallback.
      } on PlatformException catch (e) {
        return <String, dynamic>{
          'ok': false,
          'error': e.message ?? 'Share failed.',
        };
      }
    }

    final mailUri = Uri(
      scheme: 'mailto',
      queryParameters: <String, String>{
        'subject': title,
        'body': combined,
      },
    );
    final launched = await launchUrl(
      mailUri,
      mode: LaunchMode.externalApplication,
    );
    return <String, dynamic>{'ok': launched};
  }

  static Future<Map<String, dynamic>> _handleHaptic(
    List<dynamic> arguments,
  ) async {
    final style = arguments.isNotEmpty && arguments.first != null
        ? arguments.first.toString().toLowerCase()
        : 'light';

    switch (style) {
      case 'heavy':
        await HapticFeedback.heavyImpact();
      case 'medium':
        await HapticFeedback.mediumImpact();
      case 'selection':
        await HapticFeedback.selectionClick();
      default:
        await HapticFeedback.lightImpact();
    }
    return <String, dynamic>{'ok': true};
  }
}
