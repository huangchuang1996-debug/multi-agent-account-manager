#!/usr/bin/env bash
set -euo pipefail

PRECHECK=0
for ARG in "$@"; do
  case "$ARG" in
    --precheck) PRECHECK=1 ;;
    --help|-h)
      echo "usage: scripts/build-ios-ipa.sh [--precheck]"
      exit 0
      ;;
    *)
      echo "error: unknown arg $ARG" >&2
      exit 2
      ;;
  esac
done

unset HOMEBREW_ASK
export IPHONEOS_DEPLOYMENT_TARGET="16.0"

# mobile sing-box 依赖 go 编译。工具链发现(项目无关,不携带任何个人路径):
#   1) 环境变量 PRISM_GO_BIN 显式指定(最高优先,可配置的钉版覆盖)
#   2) 系统 PATH 已有 go
#   3) 通用候选:$HOME/bin、$HOME/.local/bin、/opt/homebrew/bin、/usr/local/bin
# 均无则明确报缺并提示配置方式,中止而非静默 panic
if ! command -v go >/dev/null 2>&1; then
  GO_CANDIDATES=()
  if [ -n "${PRISM_GO_BIN:-}" ]; then GO_CANDIDATES+=("$PRISM_GO_BIN"); fi
  GO_CANDIDATES+=("$HOME/bin" "$HOME/.local/bin" "/opt/homebrew/bin" "/usr/local/bin")
  for GOBIN in "${GO_CANDIDATES[@]}"; do
    if [ -x "$GOBIN/go" ]; then
      export PATH="$GOBIN:$PATH"
      echo "[ios] go 工具链发现注入: $GOBIN"
      break
    fi
  done
  if ! command -v go >/dev/null 2>&1; then
    echo "[ios] 缺 go 工具链——mobile sing-box 无法编译,中止。" >&2
    echo "[ios] 配置方式:安装 go 入 PATH,或 export PRISM_GO_BIN=<go 的 bin 目录> 后重跑" >&2
    exit 1
  fi
fi

# xcodegen 同理——工程生成依赖。发现序:PRISM_XCODEGEN_BIN → PATH → 通用候选
if ! command -v xcodegen >/dev/null 2>&1; then
  XCG_CANDIDATES=()
  if [ -n "${PRISM_XCODEGEN_BIN:-}" ]; then XCG_CANDIDATES+=("$PRISM_XCODEGEN_BIN"); fi
  XCG_CANDIDATES+=("$HOME/bin" "$HOME/.local/bin" "/opt/homebrew/bin" "/usr/local/bin")
  for XCG in "${XCG_CANDIDATES[@]}"; do
    if [ -x "$XCG/xcodegen" ]; then
      export PATH="$XCG:$PATH"
      echo "[ios] xcodegen 发现注入: $XCG"
      break
    fi
  done
  if ! command -v xcodegen >/dev/null 2>&1; then
    echo "[ios] 缺 xcodegen——工程无法生成,中止。" >&2
    echo "[ios] 配置方式:brew install xcodegen,或 export PRISM_XCODEGEN_BIN=<xcodegen 的 bin 目录> 后重跑" >&2
    exit 1
  fi
fi

if ! command -v xcodebuild >/dev/null 2>&1 && [ ! -x /usr/bin/xcodebuild ]; then
  echo "[ios] 缺 xcodebuild——无法做 iOS 预检或构建,中止。" >&2
  echo "[ios] 配置方式:安装 Xcode 命令行工具；本预检不启动构建、签名或安装" >&2
  exit 1
fi

if [ "$PRECHECK" = "1" ]; then
  echo "[precheck] ios ipa toolchain ok"
  echo "  real entry: scripts/build-ios-ipa.sh"
  echo "  retired entry: scripts/build-ios-unsigned.sh"
  echo "  go=$(command -v go)"
  echo "  xcodegen=$(command -v xcodegen)"
  echo "  xcodebuild=$(command -v xcodebuild || echo /usr/bin/xcodebuild)"
  echo "  unsigned IPA is compile evidence, not installable or signed evidence"
  echo "  build not started; signing not started; install not started"
  exit 0
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

npm run build

# 0451:dist→gen/apple/assets 同步——tauri ios init 仅首次拷贝,后续 vite 新资产
# 不跟进会静默打包旧前端(0347 资产滞留实证)。每轮显式同步,陈旧文件清除,
# 缺 dist 或同步后资产名不一致即中止,不得静默继续
if [ ! -f "dist/index.html" ]; then
  echo "[ios] dist/index.html 缺失——vite 产物不可用,中止" >&2
  exit 1
fi
if [ -d "src-tauri/gen/apple/assets" ]; then
  rsync -a --delete --exclude '.DS_Store' "dist/" "src-tauri/gen/apple/assets/"
  echo "[ios] dist → gen/apple/assets 同步完成(陈旧清除)"
  # 同步实证:dist 主资产名必须出现在同步后目录
  MAIN_ASSET="$(ls dist/assets/index-*.js 2>/dev/null | head -1 | xargs basename 2>/dev/null || true)"
  if [ -n "$MAIN_ASSET" ] && [ ! -f "src-tauri/gen/apple/assets/assets/$MAIN_ASSET" ]; then
    echo "[ios] 同步后主资产 $MAIN_ASSET 缺失——中止" >&2
    exit 1
  fi
fi

if [ ! -f "src-tauri/gen/apple/project.yml" ]; then
  npm run tauri -- ios init --ci --skip-targets-install
fi

if [ -d "$ROOT_DIR/src-tauri/icons/ios" ] && [ -d "$ROOT_DIR/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset" ]; then
  cp -f "$ROOT_DIR/src-tauri/icons/ios/"*.png "$ROOT_DIR/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset/"
fi

cargo build --locked --manifest-path src-tauri/Cargo.toml --target aarch64-apple-ios --release --lib --features tauri/custom-protocol

LIB_SRC="$ROOT_DIR/src-tauri/target/aarch64-apple-ios/release/libmulti_agent_account_manager_lib.a"
LIB_DST_DIR="$ROOT_DIR/src-tauri/gen/apple/Externals/arm64/release"
if [ ! -f "$LIB_SRC" ]; then
  echo "未找到编译后的 iOS 静态库: $LIB_SRC" >&2
  exit 1
fi
mkdir -p "$LIB_DST_DIR"
cp -f "$LIB_SRC" "$LIB_DST_DIR/libapp.a"

python3 - "$ROOT_DIR/src-tauri/gen/apple/project.yml" "$ROOT_DIR/src-tauri/tauri.conf.json" <<'PY'
import json
import pathlib
import re
import sys

path = pathlib.Path(sys.argv[1])
config = json.loads(pathlib.Path(sys.argv[2]).read_text(encoding="utf-8"))
app_version = config["version"]
product_name = str(config.get("productName") or "").strip()
if not product_name:
    raise SystemExit("tauri.conf.json productName is empty")
text = path.read_text(encoding="utf-8")
orig = text

text = re.sub(
    r"(?m)^(\s*CFBundleShortVersionString:\s*).*$",
    rf'\1"{app_version}"',
    text,
)
text = re.sub(
    r"(?m)^(\s*CFBundleVersion:\s*).*$",
    rf'\1"{app_version}"',
    text,
)

if "- sdk: Network.framework" not in text:
    anchor = "      - sdk: WebKit.framework\n"
    if anchor in text:
        text = text.replace(anchor, anchor + "      - sdk: Network.framework\n", 1)
if "- sdk: AVFoundation.framework" not in text:
    anchor = "      - sdk: Network.framework\n"
    if anchor in text:
        text = text.replace(anchor, anchor + "      - sdk: AVFoundation.framework\n", 1)
for sdk_dep in ("CoreFoundation.framework", "SystemConfiguration.framework", "libresolv.tbd"):
    dep_line = f"- sdk: {sdk_dep}"
    if dep_line not in text:
        anchor = "      - sdk: AVFoundation.framework\n"
        if anchor in text:
            text = text.replace(anchor, f"{anchor}      {dep_line}\n", 1)

text = re.sub(
    r"(?m)^(      PRODUCT_NAME:\s*).+$",
    r"\1AccountManager",
    text,
)
display_value = json.dumps(product_name, ensure_ascii=False)
if re.search(r"(?m)^\s*CFBundleDisplayName:", text):
    text = re.sub(
        r"(?m)^(\s*CFBundleDisplayName:\s*).*$",
        lambda match: match.group(1) + display_value,
        text,
    )
else:
    text = text.replace(
        "        LSRequiresIPhoneOS: true\n",
        f"        CFBundleDisplayName: {display_value}\n        LSRequiresIPhoneOS: true\n",
        1,
    )
if f"CFBundleDisplayName: {display_value}" not in text:
    raise SystemExit("failed to write CFBundleDisplayName from productName")
for key in ("LSSupportsOpeningDocumentsInPlace", "UIFileSharingEnabled"):
    if f"        {key}:" not in text:
        anchor = "        LSRequiresIPhoneOS: true\n"
        text = text.replace(anchor, f"{anchor}        {key}: true\n", 1)
if "        NSLocalNetworkUsageDescription:" not in text:
    text = text.replace(
        "        LSRequiresIPhoneOS: true\n",
        "        LSRequiresIPhoneOS: true\n        NSLocalNetworkUsageDescription: 用于局域网多端加密同步账号与登录态\n",
        1,
    )
if "        NSCameraUsageDescription:" not in text:
    text = text.replace(
        "        NSLocalNetworkUsageDescription: 用于局域网多端加密同步账号与登录态\n",
        "        NSLocalNetworkUsageDescription: 用于局域网多端加密同步账号与登录态\n        NSCameraUsageDescription: 用于扫描局域网同步二维码，快速导入账号与登录态\n",
        1,
    )
if "        NSMicrophoneUsageDescription:" not in text:
    text = text.replace(
        "        NSCameraUsageDescription: 用于扫描局域网同步二维码，快速导入账号与登录态\n",
        "        NSCameraUsageDescription: 用于扫描局域网同步二维码，快速导入账号与登录态\n        NSMicrophoneUsageDescription: 用于在 AI 助手页面中进行实时语音对话\n",
        1,
    )
if "        NSAppTransportSecurity:" not in text:
    text = text.replace(
        "        LSRequiresIPhoneOS: true\n",
        "        LSRequiresIPhoneOS: true\n        NSAppTransportSecurity:\n          NSAllowsLocalNetworking: true\n",
        1,
    )

text = text.replace("      - path: LaunchScreen.storyboard\n", "")
text = text.replace("        UILaunchStoryboardName: LaunchScreen\n", "        UILaunchScreen: {}\n")

# SKIP 守卫注入:模板可能为 npm run 或 node 直调两种形态——任一命中即替换;
# 两形态都不命中且未含守卫时必须显式失败,杜绝静默 no-op 导致 xcode 阶段
# 重入 tauri xcode-script 索要 cli-options-server.json 而 BUILD FAILED
_injected = False
for old_script in (
    '          npm run -- tauri ios xcode-script',
    '          node tauri ios xcode-script',
):
    new_script = '          [ "${SKIP_TAURI_XCODE_SCRIPT:-0}" = "1" ] || ' + old_script.strip()
    if new_script in text:
        _injected = True
        break
    if old_script in text:
        text = text.replace(old_script, new_script, 1)
        _injected = True
        break
if not _injected and 'SKIP_TAURI_XCODE_SCRIPT' not in text:
    raise SystemExit("xcode-script SKIP 守卫注入失败:project.yml 模板漂移——显式中止,不得静默继续")

icons_block = (
    "        CFBundleIcons:\n"
    "          CFBundlePrimaryIcon:\n"
    "            CFBundleIconFiles:\n"
    "              - AppIcon60x60\n"
    "        CFBundleIcons~ipad:\n"
    "          CFBundlePrimaryIcon:\n"
    "            CFBundleIconFiles:\n"
    "              - AppIcon60x60\n"
    "              - AppIcon76x76\n"
    "              - AppIcon83.5x83.5\n"
)

text = text.replace("      - path: Assets.xcassets\n", "")
if "CFBundleIcons:" not in text:
    launch_anchor = "        UILaunchScreen: {}\n"
    if launch_anchor in text:
        text = text.replace(launch_anchor, launch_anchor + icons_block, 1)

if text != orig:
    path.write_text(text, encoding="utf-8")
PY

(
  cd "$ROOT_DIR/src-tauri/gen/apple"
  xcodegen generate --spec project.yml
)

OUT_DIR="$ROOT_DIR/src-tauri/target/ios"
BUILD_DIR="$OUT_DIR/Build"
SYM_DIR="$OUT_DIR/Sym"
OBJ_DIR="$OUT_DIR/Obj"
PAYLOAD_DIR="$OUT_DIR/Payload"
IPA_PATH="$OUT_DIR/account-manager-ios-unsigned.ipa"

rm -rf "$BUILD_DIR" "$PAYLOAD_DIR" "$IPA_PATH"
mkdir -p "$BUILD_DIR" "$SYM_DIR" "$OBJ_DIR"

SKIP_TAURI_XCODE_SCRIPT=1 xcodebuild \
  -project "$ROOT_DIR/src-tauri/gen/apple/multi-agent-account-manager.xcodeproj" \
  -target "multi-agent-account-manager_iOS" \
  -configuration release \
  -sdk iphoneos \
  CONFIGURATION_BUILD_DIR="$BUILD_DIR" \
  SYMROOT="$SYM_DIR" \
  OBJROOT="$OBJ_DIR" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=YES \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  DEVELOPMENT_TEAM="" \
  IPHONEOS_DEPLOYMENT_TARGET=16.0 \
  build

APP_PATH="$(find "$BUILD_DIR" -maxdepth 1 -name '*.app' -print -quit)"
if [ -z "$APP_PATH" ] || [ ! -d "$APP_PATH" ]; then
  echo "未找到构建产物 .app" >&2
  exit 1
fi

ICON_SRC_DIR="$ROOT_DIR/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset"
cp -f "$ICON_SRC_DIR/AppIcon-60x60@2x.png" "$APP_PATH/AppIcon60x60@2x.png"
cp -f "$ICON_SRC_DIR/AppIcon-60x60@3x.png" "$APP_PATH/AppIcon60x60@3x.png"
cp -f "$ICON_SRC_DIR/AppIcon-76x76@2x.png" "$APP_PATH/AppIcon76x76@2x~ipad.png"
cp -f "$ICON_SRC_DIR/AppIcon-83.5x83.5@2x.png" "$APP_PATH/AppIcon83.5x83.5@2x~ipad.png"

if [ ! -f "$APP_PATH/Assets.car" ] && [ ! -f "$APP_PATH/AppIcon60x60@2x.png" ]; then
  echo "构建产物缺少 AppIcon（未生成 Assets.car 且无兜底 PNG）" >&2
  exit 1
fi
if ! plutil -p "$APP_PATH/Info.plist" | grep -q "CFBundleIcons"; then
  echo "构建产物 Info.plist 缺少 CFBundleIcons" >&2
  exit 1
fi

mkdir -p "$PAYLOAD_DIR"
cp -R "$APP_PATH" "$PAYLOAD_DIR/"
APP_BASENAME="$(basename "$APP_PATH")"
rm -rf "$PAYLOAD_DIR/$APP_BASENAME/_CodeSignature"

(
  cd "$OUT_DIR"
  zip -qry "account-manager-ios-unsigned.ipa" "Payload"
)
rm -rf "$PAYLOAD_DIR"

echo "Generated unsigned IPA compile artifact (not installable evidence): $IPA_PATH"
ls -lh "$IPA_PATH"
