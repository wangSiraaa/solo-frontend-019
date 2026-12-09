#!/usr/bin/env bash
# 本地演练浏览器准备（无需 root）：
#  1) npm 依赖里的 playwright 1.49.x 会自带驱动；
#  2) 从可达镜像下载与 playwright 1.49 匹配的 Chromium（arm64/x64 自动识别）到 ~/.cache/ms-playwright；
#  3) 用 apt 下载 Chrome 运行所需 deb 并解包到 ~/.cache/chrome-libs/root，运行时由 drill 注入 LD_LIBRARY_PATH。
# 已具备系统 Chrome/Chromium 时，可直接 `CHROME_BIN=/path/to/chrome npm run drill` 跳过本脚本。
set -euo pipefail

PW_REV="1148"
PW_VERSION="131.0.6778.33"
ARCH="$(uname -m)"
case "$ARCH" in
  aarch64|arm64) PW_ARCH="linux-arm64"; DEB_ARCH="arm64" ;;
  x86_64|amd64)  PW_ARCH="linux"; DEB_ARCH="amd64" ;;
  *) echo "不支持的架构: $ARCH"; exit 1 ;;
esac

MIRROR="${PLAYWRIGHT_DOWNLOAD_MIRROR:-https://cdn.npmmirror.com/binaries/playwright}"
PW_DIR="$HOME/.cache/ms-playwright/chromium-${PW_REV}"
CHROME_BIN="${PW_DIR}/chrome-linux/chrome"

if [ ! -x "$CHROME_BIN" ]; then
  echo "[setup] 下载 Playwright Chromium ${PW_VERSION} (${PW_ARCH})"
  mkdir -p "$HOME/.cache/pw-dl" "$PW_DIR"
  ZIP="$HOME/.cache/pw-dl/chromium-${PW_ARCH}.zip"
  curl -fL --retry 3 -o "$ZIP" "${MIRROR}/builds/chromium/${PW_REV}/chromium-${PW_ARCH}.zip"
  unzip -q -o "$ZIP" -d "$PW_DIR"
else
  echo "[setup] 已存在 $CHROME_BIN"
fi

LIB_ROOT="$HOME/.cache/chrome-libs/root"
if [ ! -d "$LIB_ROOT/usr/lib/${DEB_ARCH}-linux-gnu" ] && [ "$DEB_ARCH" = "arm64" ]; then
  echo "[setup] 下载并解包 Chrome 运行依赖到 $LIB_ROOT"
  DEB_DIR="$HOME/.cache/chrome-libs/debs"
  APT_ROOT="/tmp/aptroot-pw"
  mkdir -p "$DEB_DIR" "$APT_ROOT/lists/partial" "$APT_ROOT/cache/archives/partial"
  apt-get -o Dir::State::Lists="$APT_ROOT/lists" -o Dir::Cache="$APT_ROOT/cache" -o Debug::NoLocking=true update -qq
  cd "$DEB_DIR"
  apt-get -o Dir::State::Lists="$APT_ROOT/lists" -o Debug::NoLocking=true download -qq \
    libnss3 libnspr4 libgbm1 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 \
    libxcomposite1 libxdamage1 libxrandr2 libxfixes3 libasound2 libatspi2.0-0 libdbus-1-3 \
    libx11-xcb1 libxrender1 libxext6 libxcb1 libx11-6 libxi6 libxtst6 libxss1 \
    libavahi-client3 libavahi-common3 libwayland-server0 libsystemd0 libkrb5support0 libgssapi-krb5-2
  mkdir -p "$LIB_ROOT"
  for d in *.deb; do dpkg-deb -x "$d" "$LIB_ROOT"; done
fi

echo "[setup] 验证 Chrome："
if [ "$DEB_ARCH" = "arm64" ]; then
  export LD_LIBRARY_PATH="$LIB_ROOT/usr/lib/${DEB_ARCH}-linux-gnu:$LIB_ROOT/lib/${DEB_ARCH}-linux-gnu:${LD_LIBRARY_PATH:-}"
fi
"$CHROME_BIN" --version
echo "[setup] 完成。运行：npm run drill"
