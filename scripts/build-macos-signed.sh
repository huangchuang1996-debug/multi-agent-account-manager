#!/bin/bash
# A00-R4-1224 退修项3:macOS 可复用构建+签名+打包链。
# 顺序:vite → tauri build --bundles dmg → 挂载取件 → ad-hoc 重签(从内到外) → 重打 dmg。
# 为何后处理:tauri bundler 无 signingIdentity 时保持 cargo 链接期 linker-signed 占位签名
# (无资源封缄),且 dmg target 组装会覆盖先前的 app 签名——签名必须在 dmg 生成后执行。
# 平台差异说明:
#   - macOS 27 dyld 严格校验 LINKEDIT 对齐;rust≤1.97 llvm-objcopy strip 错位由
#     Cargo.toml [profile.release.build-override] strip="none" 真修复(构建期工具不发货)
#   - ad-hoc 签名是 Apple 官方支持的本地签名形式;spctl 系统信任需开发者证书+公证,
#     本机无证书——结构验证(codesign --verify --deep --strict)与系统信任严格分层,不绕过
set -euo pipefail
cd "$(dirname "$0")/.."

echo "[1/5] vite frontend build"
npx vite build

echo "[2/5] tauri build --bundles dmg"
export RUSTFLAGS="-C strip=none"
npx tauri build --config src-tauri/tauri.desktop.conf.json --bundles dmg --ci -- --locked 2>&1 | tail -4

DMG=$(ls src-tauri/target/release/bundle/dmg/*.dmg 2>/dev/null | head -1)
if [ -z "$DMG" ]; then echo "error: no dmg produced" >&2; exit 3; fi
echo "[3/5] mount + extract: $DMG"
WORK=$(mktemp -d /tmp/dmg-sign-XXXXXX)
MOUNT=$(hdiutil attach -readonly -nobrowse "$DMG" | grep -o '/Volumes/.*' | head -1)
if [ -z "$MOUNT" ]; then echo "error: mount failed" >&2; exit 4; fi
APP_IN=$(ls -d "$MOUNT"/*.app | head -1)
APP_NAME=$(basename "$APP_IN")
cp -R "$APP_IN" "$WORK/"
hdiutil detach "$MOUNT" -quiet || hdiutil detach "$MOUNT" -force

echo "[4/5] resign"
scripts/sign-macos-app.sh "$WORK/$APP_NAME"

echo "[5/5] repack dmg"
OUT_DIR="src-tauri/target/release/bundle/dmg-signed"
mkdir -p "$OUT_DIR"
OUT_DMG="$OUT_DIR/$(basename "$DMG")"
rm -f "$OUT_DMG"
# 复刻 tauri dmg 布局:app + Applications 软链
STAGE="$WORK/stage"
mkdir -p "$STAGE"
mv "$WORK/$APP_NAME" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "${APP_NAME%.app}" -srcfolder "$STAGE" -ov -format UDZO "$OUT_DMG"
rm -rf "$WORK"

echo "[done] signed dmg: $OUT_DMG"
shasum -a 256 "$OUT_DMG"
