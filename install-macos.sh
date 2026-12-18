#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_PY="${PROJECT_DIR}/host.py"
EXT_DIR="${PROJECT_DIR}/extension"
MANIFEST_JSON="${EXT_DIR}/manifest.json"
HOST_NAME="edu.tsinghua.web_learning_downloader"
INSTALL_DIR="${HOME}/Library/Application Support/WebLearningDownloader"
CUSTOM_MANIFEST_DIR=""
PYTHON_BIN=""
PRINT_ONLY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --print-only)
      PRINT_ONLY=1
      shift
      ;;
    --python)
      PYTHON_BIN="${2:-}"
      shift 2
      ;;
    --manifest-dir)
      CUSTOM_MANIFEST_DIR="${2:-}"
      shift 2
      ;;
    --install-dir)
      INSTALL_DIR="${2:-}"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
用法: ./install-macos.sh [--print-only] [--python /path/to/python3] [--manifest-dir /path/to/dir] [--install-dir /path/to/dir]

在 macOS 上将本地归档宿主安装到 ~/Library/Application Support/WebLearningDownloader
（避开 ~/Documents 的 macOS 权限拦截），并注册到 Chrome 及已安装的 Chromium 浏览器。
EOF
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "${HOST_PY}" || ! -f "${MANIFEST_JSON}" ]]; then
  echo "找不到 host.py 或 extension/manifest.json，请在项目根目录运行此脚本。" >&2
  exit 1
fi

pick_python() {
  if [[ -n "${PYTHON_BIN}" ]]; then
    if [[ ! -x "${PYTHON_BIN}" ]]; then
      echo "指定的 Python 不可执行: ${PYTHON_BIN}" >&2
      exit 1
    fi
    printf '%s\n' "${PYTHON_BIN}"
    return
  fi

  local candidates=(
    "/opt/homebrew/bin/python3"
    "/usr/local/bin/python3"
    "/Library/Frameworks/Python.framework/Versions/Current/bin/python3"
  )
  if command -v python3 >/dev/null 2>&1; then
    candidates+=("$(command -v python3)")
  fi
  candidates+=("/usr/bin/python3")

  local best=""
  for candidate in "${candidates[@]}"; do
    [[ -x "${candidate}" ]] || continue
    if [[ "${candidate}" == *"/.gemini/"* ]]; then
      continue
    fi
    if "${candidate}" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' >/dev/null 2>&1; then
      printf '%s\n' "${candidate}"
      return
    fi
    if [[ -z "${best}" ]] && "${candidate}" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)' >/dev/null 2>&1; then
      best="${candidate}"
    fi
  done

  if [[ -n "${best}" ]]; then
    printf '%s\n' "${best}"
    return
  fi

  echo "未找到可用的 Python 3.9+，请先安装 Python 3（例如 brew install python）。" >&2
  exit 1
}

PYTHON_BIN="$(pick_python)"
LAUNCHER_PATH="${INSTALL_DIR}/run-host-macos.sh"

EXT_ID="$("${PYTHON_BIN}" - "${MANIFEST_JSON}" <<'PY'
import base64, hashlib, json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    key = json.load(f)['key']
digest = hashlib.sha256(base64.b64decode(key)).hexdigest()[:32]
alphabet = 'abcdefghijklmnop'
print(''.join(alphabet[int(ch, 16)] for ch in digest))
PY
)"

BODY="$("${PYTHON_BIN}" - "${HOST_NAME}" "${LAUNCHER_PATH}" "${EXT_ID}" <<'PY'
import json, sys
host_name, launcher_path, ext_id = sys.argv[1:4]
print(json.dumps({
    'name': host_name,
    'description': 'Web Learning local file archive',
    'path': launcher_path,
    'type': 'stdio',
    'allowed_origins': [f'chrome-extension://{ext_id}/'],
}, indent=2, ensure_ascii=False))
PY
)"

if [[ "${PRINT_ONLY}" -eq 1 ]]; then
  printf '%s\n' "${BODY}"
  exit 0
fi

# Install runtime files outside ~/Documents so macOS TCC never blocks Chrome from spawning the host.
mkdir -p "${INSTALL_DIR}"
cp "${PROJECT_DIR}/host.py" "${PROJECT_DIR}/web_learning.py" "${PROJECT_DIR}/sync_reports.py" "${INSTALL_DIR}/"
cat > "${LAUNCHER_PATH}" <<EOF
#!/bin/sh
exec "${PYTHON_BIN}" "${INSTALL_DIR}/host.py" "\$@"
EOF
chmod 755 "${LAUNCHER_PATH}"

REGISTERED=()
if [[ -n "${CUSTOM_MANIFEST_DIR}" ]]; then
  mkdir -p "${CUSTOM_MANIFEST_DIR}"
  printf '%s\n' "${BODY}" > "${CUSTOM_MANIFEST_DIR}/${HOST_NAME}.json"
  REGISTERED+=("${CUSTOM_MANIFEST_DIR}/${HOST_NAME}.json")
else
  APP_SUPPORT="${HOME}/Library/Application Support"
  # Always register Google Chrome; also register other installed Chromium browsers automatically.
  CHROME_DIR="${APP_SUPPORT}/Google/Chrome/NativeMessagingHosts"
  mkdir -p "${CHROME_DIR}"
  printf '%s\n' "${BODY}" > "${CHROME_DIR}/${HOST_NAME}.json"
  REGISTERED+=("${CHROME_DIR}/${HOST_NAME}.json")

  for browser_base in \
    "Google/Chrome Beta" \
    "Google/Chrome Canary" \
    "Chromium" \
    "Microsoft Edge" \
    "BraveSoftware/Brave-Browser" \
    "Arc/User Data"
  do
    if [[ -d "${APP_SUPPORT}/${browser_base}" ]]; then
      target_dir="${APP_SUPPORT}/${browser_base}/NativeMessagingHosts"
      mkdir -p "${target_dir}"
      printf '%s\n' "${BODY}" > "${target_dir}/${HOST_NAME}.json"
      REGISTERED+=("${target_dir}/${HOST_NAME}.json")
    fi
  done
fi

echo "已完成 macOS Chrome Native Messaging 注册。"
echo "Python 解释器：${PYTHON_BIN} ($("${PYTHON_BIN}" --version 2>&1))"
echo "本地宿主目录：${INSTALL_DIR}"
echo "启动脚本：${LAUNCHER_PATH}"
for manifest in "${REGISTERED[@]}"; do
  echo "已写入宿主清单：${manifest}"
done
echo "Chrome 扩展目录：${EXT_DIR}"
echo "扩展 ID：${EXT_ID}"
echo "MCP 启动命令：${LAUNCHER_PATH} --mcp"
echo ""
echo "下一步："
echo "1. 打开 Chrome，访问 chrome://extensions，确认扩展已加载（若刚修改代码请点一下扩展卡片上的刷新图标）。"
echo "2. 点击工具栏中的扩展图标，点击「重新检测」。"
