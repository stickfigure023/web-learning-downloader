#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_DIR="${PROJECT_DIR}/dist"
STAGE_DIR="$(mktemp -d)"
ARCHIVE_NAME="WebLearning-macOS.zip"
ARCHIVE_PATH="${DIST_DIR}/${ARCHIVE_NAME}"
SHA_PATH="${ARCHIVE_PATH}.sha256"

cleanup() {
  rm -rf "${STAGE_DIR}"
}
trap cleanup EXIT

mkdir -p "${DIST_DIR}"

PAYLOAD_DIR="${STAGE_DIR}/WebLearning-macOS"
mkdir -p "${PAYLOAD_DIR}/extension" "${PAYLOAD_DIR}/scripts"

cp "${PROJECT_DIR}/host.py" \
   "${PROJECT_DIR}/web_learning.py" \
   "${PROJECT_DIR}/sync_reports.py" \
   "${PROJECT_DIR}/install-macos.sh" \
   "${PROJECT_DIR}/uninstall-macos.sh" \
   "${PROJECT_DIR}/plugin.json" \
   "${PROJECT_DIR}/mcp_config.json" \
   "${PROJECT_DIR}/README.md" \
   "${PROJECT_DIR}/PRIVACY.md" \
   "${PAYLOAD_DIR}/"

chmod 755 "${PAYLOAD_DIR}/install-macos.sh" "${PAYLOAD_DIR}/uninstall-macos.sh"

cp -R "${PROJECT_DIR}/extension/." "${PAYLOAD_DIR}/extension/"
cp -R "${PROJECT_DIR}/skills" "${PAYLOAD_DIR}/skills"
cp "${PROJECT_DIR}/scripts/start-mcp.mjs" "${PAYLOAD_DIR}/scripts/start-mcp.mjs"

cat > "${PAYLOAD_DIR}/START-HERE-MACOS.txt" <<'EOF'
网络学堂资料同步（macOS + Chrome）

1. 打开「终端」，进入解压后的本文件夹，运行：
   ./install-macos.sh
2. 打开 Chrome 访问 chrome://extensions，开启右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择本文件夹里的 extension 文件夹。
4. 建议在 Chrome 设置（chrome://settings/downloads）中把默认下载位置改为普通目录（如 ~/ChromeDownloads），并关闭「下载前询问每个文件的保存位置」，避免 macOS 限制后台读取系统 Downloads 目录。
5. 点击 Chrome 工具栏中的扩展图标；如提示检查安装，点「重新检测」。

如需卸载本地注册（不删除已归档资料），运行：
   ./uninstall-macos.sh
EOF

find "${PAYLOAD_DIR}" -name '.DS_Store' -delete
find "${PAYLOAD_DIR}" -name '__pycache__' -exec rm -rf {} +

rm -f "${ARCHIVE_PATH}" "${SHA_PATH}"
(
  cd "${STAGE_DIR}"
  zip -r -q -X "${ARCHIVE_PATH}" "WebLearning-macOS"
)

HASH="$(shasum -a 256 "${ARCHIVE_PATH}" | awk '{print $1}')"
printf '%s  %s\n' "${HASH}" "${ARCHIVE_NAME}" > "${SHA_PATH}"

echo "已生成：${ARCHIVE_PATH}"
echo "校验值：${SHA_PATH} (${HASH})"
