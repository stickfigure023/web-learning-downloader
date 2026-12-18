#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_NAME="edu.tsinghua.web_learning_downloader"
APP_SUPPORT="${HOME}/Library/Application Support"

for browser_base in \
  "Google/Chrome" \
  "Google/Chrome Beta" \
  "Google/Chrome Canary" \
  "Chromium" \
  "Microsoft Edge" \
  "BraveSoftware/Brave-Browser" \
  "Arc/User Data"
do
  rm -f "${APP_SUPPORT}/${browser_base}/NativeMessagingHosts/${HOST_NAME}.json"
done

rm -rf "${APP_SUPPORT}/WebLearningDownloader"
rm -f "${PROJECT_DIR}/scripts/run-host-macos.sh"
echo "已解除 macOS 本地程序注册。可以在 Chrome 扩展管理页移除此扩展。资料目录和历史记录仍保留。"
