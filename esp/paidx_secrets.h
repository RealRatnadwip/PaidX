#pragma once

// PaidX POS provisioning secrets (LOCAL ONLY — gitignored, never committed).

// Wi-Fi fallback (touch-panel setup overrides once saved)
#define PAIDX_WIFI_SSID         "0day"
#define PAIDX_WIFI_PASSWORD     "Nwolf@123"

// Device credentials (minted via `node mint-device.mjs`)
#define PAIDX_DEVICE_UUID       "#001"
#define PAIDX_DEVICE_TOKEN      "psk_d6187915992b28f7acaf227169a211072b92a0d2b1989168"

// Merchant configuration
#define PAIDX_MERCHANT_ID       "#001"
#define PAIDX_MERCHANT_ADDRESS  "0x7B52dcb074EF9C189BDFb0c19bE7094C277a94F6"

// Network & backend API
#define PAIDX_EXPECTED_CHAIN_ID 11155111UL
#define PAIDX_API_BASE          "https://console.paidx.cc/api"
#define PAIDX_ALLOW_INSECURE    1
