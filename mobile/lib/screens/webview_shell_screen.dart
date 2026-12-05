import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:flutter_native_splash/flutter_native_splash.dart';
import 'package:url_launcher/url_launcher.dart';

import '../config/app_config.dart';
import '../services/js_bridge.dart';
import '../services/network_service.dart';
import '../services/permission_service.dart';
import '../ui/brand_theme.dart';
import '../ui/error_screen.dart';
import '../ui/offline_banner.dart';
import '../ui/offline_overlay.dart';
import '../ui/splash_view.dart';

enum _ShellPhase {
  checkingInitial,
  webViewActive,
  errorScreen,
}

class WebViewShellScreen extends StatefulWidget {
  const WebViewShellScreen({
    super.key,
    this.initialUrl = AppConfig.appUrl,
    NetworkService? networkService,
  }) : _networkService = networkService;

  final String initialUrl;
  final NetworkService? _networkService;

  @override
  State<WebViewShellScreen> createState() => _WebViewShellScreenState();
}

class _WebViewShellScreenState extends State<WebViewShellScreen>
    with WidgetsBindingObserver {
  late final NetworkService _networkService;
  InAppWebViewController? _webViewController;
  PullToRefreshController? _pullToRefreshController;

  StreamSubscription<bool>? _connectivitySub;
  Timer? _loadTimeoutTimer;
  Timer? _autoRetryTimer;

  _ShellPhase _phase = _ShellPhase.checkingInitial;
  AppErrorKind _errorKind = AppErrorKind.offline;

  bool _hasLoadedPage = false;
  bool _isOffline = false;
  bool _isRetrying = false;
  bool _canGoBack = false;
  double _progress = 0;
  String _lastUrl = AppConfig.appUrl;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _lastUrl = widget.initialUrl;
    _networkService = widget._networkService ?? NetworkService();

    _pullToRefreshController = PullToRefreshController(
      settings: PullToRefreshSettings(
        color: PaidXColors.cyan,
        backgroundColor: PaidXColors.surface,
      ),
      onRefresh: _handlePullToRefresh,
    );

    _listenConnectivity();
    _runInitialPreflight();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _connectivitySub?.cancel();
    _loadTimeoutTimer?.cancel();
    _autoRetryTimer?.cancel();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Resume cleanly without reloading the active page (preserves MetaMask /
    // WalletConnect round-trips). Only re-check if we are currently offline.
    if (state == AppLifecycleState.resumed && _isOffline) {
      _recheckMidSession();
    }
  }

  void _listenConnectivity() {
    _connectivitySub = _networkService.onConnectivityChanged.listen((online) {
      if (!mounted) return;
      if (!online) {
        _handleMidSessionDrop();
      } else if (_isOffline || _phase == _ShellPhase.errorScreen) {
        _recheckAndRecover();
      }
    });
  }

  Future<void> _runInitialPreflight() async {
    setState(() {
      _phase = _ShellPhase.checkingInitial;
      _isRetrying = true;
    });

    final status = await _networkService.checkReachability(
      targetUrl: _lastUrl,
    );

    if (!mounted) return;
    FlutterNativeSplash.remove();

    if (status == ReachabilityStatus.reachable) {
      setState(() {
        _isOffline = false;
        _isRetrying = false;
        _phase = _ShellPhase.webViewActive;
      });
      _startLoadTimeout();
      unawaited(PermissionService.requestNotificationPermission());
    } else {
      setState(() {
        _isOffline = status == ReachabilityStatus.offline;
        _isRetrying = false;
        _errorKind = _mapReachabilityToError(status);
        _phase = _ShellPhase.errorScreen;
      });
      if (_isOffline) {
        _scheduleAutoRetry();
      }
    }
  }

  void _handleMidSessionDrop() {
    if (_phase == _ShellPhase.checkingInitial) return;
    setState(() {
      _isOffline = true;
    });
    _scheduleAutoRetry();
  }

  Future<void> _recheckMidSession() async {
    if (_isRetrying) return;
    setState(() => _isRetrying = true);

    final status = await _networkService.checkReachability(targetUrl: _lastUrl);
    if (!mounted) return;
    FlutterNativeSplash.remove();

    if (status == ReachabilityStatus.reachable) {
      _autoRetryTimer?.cancel();
      setState(() {
        _isOffline = false;
        _isRetrying = false;
        if (_phase == _ShellPhase.errorScreen) {
          _phase = _ShellPhase.webViewActive;
        }
      });
      if (!_hasLoadedPage) {
        _startLoadTimeout();
        await _webViewController?.loadUrl(
          urlRequest: URLRequest(url: WebUri(_lastUrl)),
        );
      }
    } else {
      setState(() {
        _isRetrying = false;
        _isOffline = status == ReachabilityStatus.offline;
      });
    }
  }

  Future<void> _recheckAndRecover() async {
    if (_phase == _ShellPhase.errorScreen) {
      await _handleRetryFromError();
    } else {
      await _recheckMidSession();
    }
  }

  void _scheduleAutoRetry() {
    _autoRetryTimer?.cancel();
    _autoRetryTimer = Timer.periodic(AppConfig.autoRetryInterval, (_) {
      if (!mounted || !_isOffline) {
        _autoRetryTimer?.cancel();
        return;
      }
      _recheckMidSession();
    });
  }

  Future<void> _handleRetryFromError() async {
    if (_isRetrying) return;
    setState(() => _isRetrying = true);

    final status = await _networkService.checkReachability(targetUrl: _lastUrl);
    if (!mounted) return;
    FlutterNativeSplash.remove();

    if (status == ReachabilityStatus.reachable) {
      _autoRetryTimer?.cancel();
      setState(() {
        _isOffline = false;
        _isRetrying = false;
        _phase = _ShellPhase.webViewActive;
      });
      _startLoadTimeout();
      await _webViewController?.loadUrl(
        urlRequest: URLRequest(url: WebUri(_lastUrl)),
      );
    } else {
      setState(() {
        _isRetrying = false;
        _isOffline = status == ReachabilityStatus.offline;
        _errorKind = _mapReachabilityToError(status);
      });
    }
  }

  Future<void> _handlePullToRefresh() async {
    final status = await _networkService.checkReachability(targetUrl: _lastUrl);
    if (!mounted) return;

    if (status != ReachabilityStatus.reachable) {
      _pullToRefreshController?.endRefreshing();
      setState(() {
        _isOffline = status == ReachabilityStatus.offline;
        if (!_hasLoadedPage) {
          _errorKind = _mapReachabilityToError(status);
          _phase = _ShellPhase.errorScreen;
        }
      });
      return;
    }

    _startLoadTimeout();
    if (defaultTargetPlatform == TargetPlatform.iOS) {
      final current = await _webViewController?.getUrl();
      await _webViewController?.loadUrl(
        urlRequest: URLRequest(url: current ?? WebUri(_lastUrl)),
      );
    } else {
      await _webViewController?.reload();
    }
  }

  void _startLoadTimeout() {
    _loadTimeoutTimer?.cancel();
    _loadTimeoutTimer = Timer(AppConfig.requestTimeout, () {
      if (!mounted) return;
      _pullToRefreshController?.endRefreshing();
      if (!_hasLoadedPage || _progress < 1.0) {
        setState(() {
          _errorKind = AppErrorKind.timeout;
          _phase = _ShellPhase.errorScreen;
        });
      }
    });
  }

  void _cancelLoadTimeout() {
    _loadTimeoutTimer?.cancel();
  }

  AppErrorKind _mapReachabilityToError(ReachabilityStatus status) {
    switch (status) {
      case ReachabilityStatus.offline:
        return AppErrorKind.offline;
      case ReachabilityStatus.timeout:
        return AppErrorKind.timeout;
      case ReachabilityStatus.sslError:
        return AppErrorKind.sslError;
      case ReachabilityStatus.serverUnreachable:
      case ReachabilityStatus.reachable:
        return AppErrorKind.serverUnreachable;
    }
  }

  Future<void> _syncCanGoBack() async {
    final canGoBack = await _webViewController?.canGoBack() ?? false;
    if (mounted && canGoBack != _canGoBack) {
      setState(() => _canGoBack = canGoBack);
    }
  }

  Future<void> _handleBackNavigation() async {
    if (_phase == _ShellPhase.errorScreen && _canGoBack) {
      setState(() => _phase = _ShellPhase.webViewActive);
      await _webViewController?.goBack();
      await _syncCanGoBack();
      return;
    }

    final controller = _webViewController;
    if (controller != null && await controller.canGoBack()) {
      await controller.goBack();
      await _syncCanGoBack();
      return;
    }

    if (!mounted) return;
    final shouldExit = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: PaidXColors.surface,
        title: const Text(
          'Exit PaidX?',
          style: TextStyle(color: PaidXColors.textPrimary),
        ),
        content: const Text(
          'Are you sure you want to close the PaidX app?',
          style: TextStyle(color: PaidXColors.textBody),
        ),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Stay'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Exit'),
          ),
        ],
      ),
    );

    if (shouldExit == true) {
      await SystemNavigator.pop();
    }
  }

  Future<void> _launchExternal(Uri uri) async {
    try {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {
      // Ignore unlaunchable external scheme without crashing WebView.
    }
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) {
          _handleBackNavigation();
        }
      },
      child: _buildScaffold(),
    );
  }

  Widget _buildScaffold() {
    if (_phase == _ShellPhase.checkingInitial) {
      return const SplashView();
    }

    if (_phase == _ShellPhase.errorScreen) {
      return ErrorScreen(
        kind: _errorKind,
        isRetrying: _isRetrying,
        canGoBack: _canGoBack,
        onBack: _canGoBack ? _handleBackNavigation : null,
        onRetry: _handleRetryFromError,
      );
    }

    return Scaffold(
      backgroundColor: PaidXColors.background,
      body: SafeArea(
        child: Stack(
          children: <Widget>[
            Column(
              children: <Widget>[
                if (_isOffline && _hasLoadedPage)
                  OfflineBanner(
                    isRetrying: _isRetrying,
                    onRetry: _recheckMidSession,
                  ),
                if (_progress > 0 && _progress < 1.0)
                  LinearProgressIndicator(
                    value: _progress,
                    minHeight: 2,
                    backgroundColor: PaidXColors.background,
                    valueColor: const AlwaysStoppedAnimation<Color>(
                      PaidXColors.cyan,
                    ),
                  ),
                Expanded(
                  child: InAppWebView(
                    initialUrlRequest: URLRequest(
                      url: WebUri(widget.initialUrl),
                    ),
                    pullToRefreshController: _pullToRefreshController,
                    initialSettings: InAppWebViewSettings(
                      javaScriptEnabled: true,
                      domStorageEnabled: true,
                      databaseEnabled: true,
                      cacheEnabled: true,
                      cacheMode: CacheMode.LOAD_DEFAULT,
                      thirdPartyCookiesEnabled: true,
                      sharedCookiesEnabled: true,
                      mixedContentMode:
                          MixedContentMode.MIXED_CONTENT_NEVER_ALLOW,
                      isInspectable: !kReleaseMode,
                      supportZoom: false,
                      builtInZoomControls: false,
                      displayZoomControls: false,
                      hardwareAcceleration: true,
                      useHybridComposition: true,
                      useShouldOverrideUrlLoading: true,
                      useOnDownloadStart: true,
                      javaScriptCanOpenWindowsAutomatically: true,
                      supportMultipleWindows: true,
                      mediaPlaybackRequiresUserGesture: false,
                      allowsInlineMediaPlayback: true,
                    ),
                    onWebViewCreated: (controller) {
                      _webViewController = controller;
                      PaidXJsBridge.registerHandlers(controller);
                    },
                    onLoadStart: (controller, url) {
                      if (url != null && AppConfig.isAllowedInAppUri(url)) {
                        _lastUrl = url.toString();
                      }
                      _startLoadTimeout();
                    },
                    onProgressChanged: (controller, progress) {
                      if (!mounted) return;
                      setState(() => _progress = progress / 100.0);
                      if (progress == 100) {
                        _cancelLoadTimeout();
                      }
                    },
                    onLoadStop: (controller, url) async {
                      _cancelLoadTimeout();
                      await _pullToRefreshController?.endRefreshing();
                      if (url != null && AppConfig.isAllowedInAppUri(url)) {
                        _lastUrl = url.toString();
                      }
                      if (mounted) {
                        setState(() {
                          _hasLoadedPage = true;
                          _progress = 1.0;
                        });
                      }
                      await _syncCanGoBack();
                    },
                    shouldOverrideUrlLoading:
                        (controller, navigationAction) async {
                      final uri = navigationAction.request.url;
                      if (uri == null) {
                        return NavigationActionPolicy.CANCEL;
                      }

                      if (AppConfig.isWalletDeepLink(uri)) {
                        await _launchExternal(uri);
                        return NavigationActionPolicy.CANCEL;
                      }

                      if (AppConfig.isAllowedInAppUri(uri)) {
                        return NavigationActionPolicy.ALLOW;
                      }

                      await _launchExternal(uri);
                      return NavigationActionPolicy.CANCEL;
                    },
                    onCreateWindow: (controller, createWindowAction) async {
                      final uri = createWindowAction.request.url;
                      if (uri == null) {
                        return false;
                      }

                      if (AppConfig.isWalletDeepLink(uri) ||
                          !AppConfig.isAllowedInAppUri(uri)) {
                        await _launchExternal(uri);
                        return false;
                      }

                      await controller.loadUrl(
                        urlRequest: URLRequest(url: uri),
                      );
                      return false;
                    },
                    onPermissionRequest: (controller, request) async {
                      final resources = request.resources;
                      final needsCamera = resources.contains(
                            PermissionResourceType.CAMERA,
                          ) ||
                          resources.contains(
                            PermissionResourceType.CAMERA_AND_MICROPHONE,
                          );
                      final needsNotifications = resources.contains(
                        PermissionResourceType.NOTIFICATIONS,
                      );
                      final needsClipboard = resources.contains(
                        PermissionResourceType.CLIPBOARD_READ,
                      );

                      var granted = true;
                      if (needsCamera) {
                        granted = granted &&
                            await PermissionService.requestCameraPermission();
                      }
                      if (needsNotifications) {
                        granted = granted &&
                            await PermissionService
                                .requestNotificationPermission();
                      }

                      if (granted &&
                          (needsCamera ||
                              needsNotifications ||
                              needsClipboard)) {
                        return PermissionResponse(
                          resources: resources,
                          action: PermissionResponseAction.GRANT,
                        );
                      }

                      return PermissionResponse(
                        resources: resources,
                        action: PermissionResponseAction.DENY,
                      );
                    },
                    onReceivedError: (controller, request, error) async {
                      if (request.isForMainFrame == false) return;
                      _cancelLoadTimeout();
                      await _pullToRefreshController?.endRefreshing();
                      if (!mounted) return;

                      final kind = _classifyWebError(error.type);
                      setState(() {
                        _errorKind = kind;
                        _isOffline = kind == AppErrorKind.offline;
                        _phase = _ShellPhase.errorScreen;
                      });
                    },
                    onReceivedHttpError:
                        (controller, request, errorResponse) async {
                      if (request.isForMainFrame == false) return;
                      final code = errorResponse.statusCode ?? 0;
                      if (code < 500) return;

                      _cancelLoadTimeout();
                      await _pullToRefreshController?.endRefreshing();
                      if (!mounted) return;

                      setState(() {
                        _errorKind = AppErrorKind.serverUnreachable;
                        _phase = _ShellPhase.errorScreen;
                      });
                    },
                    onReceivedServerTrustAuthRequest:
                        (controller, challenge) async {
                      // Strictly reject untrusted/invalid SSL certificates.
                      _cancelLoadTimeout();
                      if (mounted) {
                        setState(() {
                          _errorKind = AppErrorKind.sslError;
                          _phase = _ShellPhase.errorScreen;
                        });
                      }
                      return ServerTrustAuthResponse(
                        action: ServerTrustAuthResponseAction.CANCEL,
                      );
                    },
                    onDownloadStartRequest: (controller, downloadRequest) async {
                      await PermissionService.requestStoragePermission();
                      final uri = downloadRequest.url;
                      final rawUrl = uri.toString();
                      if (uri.scheme == 'data' &&
                          rawUrl.startsWith('data:image/')) {
                        final saved = await PermissionService.saveDataImage(
                          rawUrl,
                          filename: downloadRequest.suggestedFilename,
                        );
                        if (!mounted) return;
                        ScaffoldMessenger.of(context).showSnackBar(
                          SnackBar(
                            content: Text(
                              saved
                                  ? 'QR image saved to Pictures/PaidX'
                                  : 'Could not save QR image',
                            ),
                          ),
                        );
                        return;
                      }
                      if (uri.scheme == 'https') {
                        await _launchExternal(uri);
                      }
                    },
                  ),
                ),
              ],
            ),
            if (_isOffline && !_hasLoadedPage)
              Positioned.fill(
                child: OfflineOverlay(
                  isRetrying: _isRetrying,
                  onRetry: _recheckMidSession,
                ),
              ),
          ],
        ),
      ),
    );
  }

  AppErrorKind _classifyWebError(WebResourceErrorType type) {
    if (type == WebResourceErrorType.TIMEOUT) {
      return AppErrorKind.timeout;
    }
    if (type == WebResourceErrorType.NOT_CONNECTED_TO_INTERNET) {
      return AppErrorKind.offline;
    }
    if (type == WebResourceErrorType.SECURE_CONNECTION_FAILED ||
        type == WebResourceErrorType.SERVER_CERTIFICATE_UNTRUSTED) {
      return AppErrorKind.sslError;
    }
    return AppErrorKind.serverUnreachable;
  }
}
