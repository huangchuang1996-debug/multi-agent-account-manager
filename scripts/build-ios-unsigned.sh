#!/bin/bash
# A00-R4-1224 退修项3:iOS 无签名可组装产物可复用构建脚本。
# 平台版本差异说明:
#   - 移动线版本规约 0.9.0(与桌面 4.0.0 叠加层有意分层,packaging 契约管控)
#   - tauri ios build 受上游 bug#16563 阻断:device 构建被误要求模拟器 runtime,
#     本机 simctl runtimes 为 0——故经 gen/apple 工程 xcodebuild 直驱,非 no-op 跳过
#   - 本机无开发者证书/描述文件:产物为未签名 .app+ipa 结构,仅证明可组装性,
#     不可装真机——结构验证与系统信任严格分层,不绕过
#   - sing-box Go runtime 需 -lresolv 链接标志(已在工程内)
set -euo pipefail
cd "$(dirname "$0")/.."
# 0850 实证:本脚本 xcodebuild 直驱路径已锈死——tauri xcode-script 需运行中 cli 供应
# cli-options-server.json,直接驱动必 rc=65。维护中的等价路径为 build-ios-ipa.sh
# (cargo 手工编译 aarch64-apple-ios + SKIP_TAURI_XCODE_SCRIPT 守卫)。显式中止并指引,
# 杜绝隐性失败被误读为构建问题。
echo "error: 本脚本已被 build-ios-ipa.sh 取代(xcode-script cli-options 依赖不可达)——请改用 scripts/build-ios-ipa.sh" >&2
exit 2
PROJ="src-tauri/gen/apple/multi-agent-account-manager.xcodeproj"
SCHEME="multi-agent-account-manager_iOS"

if [ ! -d "$PROJ" ]; then
  echo "error: gen/apple 工程不存在——需先 tauri ios init 生成(一次性)" >&2
  exit 2
fi

echo "[1/4] vite frontend build"
npx vite build

echo "[2/4] sync assets into gen/apple/assets"
rm -rf src-tauri/gen/apple/assets/index.html src-tauri/gen/apple/assets/assets src-tauri/gen/apple/assets/logos 2>/dev/null || true
cp -R dist/index.html src-tauri/gen/apple/assets/ 2>/dev/null || cp dist/index.html src-tauri/gen/apple/assets/index.html
cp -R dist/assets src-tauri/gen/apple/assets/ 2>/dev/null || true
cp -R dist/logos src-tauri/gen/apple/assets/ 2>/dev/null || true
cp -R dist/prism src-tauri/gen/apple/assets/ 2>/dev/null || true

# -lresolv 幂等注入:sing-box Go runtime 需要 _res_9_* 符号;gen/apple regen 会丢——每次构建前补
PBXPROJ="src-tauri/gen/apple/multi-agent-account-manager.xcodeproj/project.pbxproj"
if [ -f "$PBXPROJ" ] && ! grep -q 'OTHER_LDFLAGS' "$PBXPROJ"; then
  echo "[2.5/4] inject -lresolv into pbxproj (idempotent — regen loses it)"
  python3 - "$PBXPROJ" <<'PYINJECT'
import sys
p=sys.argv[1]
src=open(p).read()
src=src.replace('SDKROOT = iphoneos;','OTHER_LDFLAGS = "-lresolv";\n\t\t\t\tSDKROOT = iphoneos;')
open(p,'w').write(src)
print('injected')
PYINJECT
fi

echo "[3/4] xcodebuild direct drive (tauri ios build blocked by upstream bug #16563)"
export RUSTFLAGS="-C strip=none"
# 无签名参数:xcodebuild 默认要求 development team——本机无描述文件且边界禁动证书,
# CODE_SIGNING_ALLOWED=NO 是 Apple 官方支持的无签名构建路径(模拟器/结构验证用途)
xcodebuild -scheme "$SCHEME" \
  -workspace "$PROJ/project.xcworkspace" \
  -sdk iphoneos -configuration release \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
  build 2>&1 | tail -6

echo "[4/4] harvest .app and pack unsigned ipa structure"
DERIVED=$(ls -dt ~/Library/Developer/Xcode/DerivedData/multi-agent-account-manager-*/Build/Products/release-iphoneos/*.app 2>/dev/null | head -1)
if [ -z "$DERIVED" ]; then echo "error: no .app in DerivedData" >&2; exit 4; fi
echo "app: $DERIVED"
OUT_DIR="src-tauri/target/ios-unsigned"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR/Payload"
cp -R "$DERIVED" "$OUT_DIR/Payload/"
APP_NAME=$(basename "$DERIVED")
# 终码一致性核验:app 内 index.html 必须与 dist 逐字节一致
if ! diff -q "$OUT_DIR/Payload/$APP_NAME/assets/index.html" dist/index.html >/dev/null 2>&1; then
  echo "error: app index.html 与 dist 终码不一致——拒绝打包" >&2
  exit 5
fi
VER=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$OUT_DIR/Payload/$APP_NAME/Info.plist" 2>/dev/null || echo 0.9.0)
IPA="$OUT_DIR/折光_${VER}_ios-unsigned.ipa"
rm -f "$IPA"
(cd "$OUT_DIR" && zip -qr "$(basename "$IPA")" Payload)
mv "$OUT_DIR/$(basename "$IPA")" "$IPA" 2>/dev/null || true
echo "[done] unsigned ipa: $IPA"
shasum -a 256 "$IPA"
