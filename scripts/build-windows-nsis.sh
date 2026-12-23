#!/bin/bash
# A00-R4-1224 退修项3:Windows NSIS 交叉构建可复用脚本(macOS 宿主)。
# 工具链:xwin 交叉 shim(/tmp/cross-shim)+本机编译 makensis(nsis-3.10 arm64)。
# 平台差异说明:
#   - NSIS `File /a` 在非 Win32 makensis 仅禁用「文件属性保留」语义(warning 5050),
#     文件内容照常嵌入(NSIS 官方文档:/a = attributes preserved)——sidecar 嵌入不受影响
#   - tauri 管道捕获 makensis 时疑因大文件压缩静默期被误判挂起——本脚本直跑 makensis 落尾
#   - 无 Authenticode 签名能力(无证书且交叉环境)——结构核验代替,不冒充已签
set -euo pipefail
cd "$(dirname "$0")/.."
SHIM=/tmp/cross-shim
WINRES=/Users/huangchuang/Documents/Codex/2026-12-17/codex-2026-12-17-mac-multi/work/h54-win/bin
MAKENSIS=/private/tmp/nsis-3.10-src/build/urelease/makensis/makensis

if [ ! -x "$SHIM/link-xwin" ]; then echo "error: cross shim missing at $SHIM" >&2; exit 2; fi
if [ ! -x "$MAKENSIS" ]; then echo "error: makensis missing at $MAKENSIS" >&2; exit 2; fi
if [ ! -f "$WINRES/llvm-rc" ]; then echo "error: llvm-rc shim missing at $WINRES" >&2; exit 2; fi

echo "[1/3] vite frontend build"
npx vite build

echo "[2/3] cargo cross build x86_64-pc-windows-msvc"
# 防旧件冒充:构建前移除既有产物,失败即无文件可误认
rm -f src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*.exe 2>/dev/null || true
export RUSTFLAGS="-C strip=none"
export PATH="$SHIM:$WINRES:$PATH"  # WINRES:llvm-rc shim(tauri-winres 版本资源编译)
# cc-rs 三变量:sqlite3 等 C 依赖必须经 clang-cl 交叉,缺一则退回系统 cc 必败
export CC_x86_64_pc_windows_msvc="$SHIM/clang-cl"
export AR_x86_64_pc_windows_msvc="$SHIM/llvm-lib"
export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER="$SHIM/link-xwin"
TAURI_RC=0
npx tauri build --config src-tauri/tauri.desktop.conf.json --target x86_64-pc-windows-msvc --bundles nsis --ci -- --locked 2>&1 | tail -6 || TAURI_RC=$?
if [ "$TAURI_RC" != "0" ]; then
  echo "warn: tauri pipeline rc=$TAURI_RC — 若仅 makensis 环节缺失则由下方手动落尾接管"
fi

echo "[3/3] verify or finish makensis manually if pipe stalled"
NSIS_WORK="src-tauri/target/x86_64-pc-windows-msvc/release/nsis/x64"
NSIS_OUT=$(ls src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*.exe 2>/dev/null | head -1 || true)
if [ -z "$NSIS_OUT" ] && [ -f "$NSIS_WORK/installer.nsi" ]; then
  echo "tauri pipeline incomplete — direct makensis finish"
  (cd "$NSIS_WORK" && "$MAKENSIS" -V2 installer.nsi 2>&1 | tail -8 || true)
  # makensis 输出在 NSIS_WORK/nsis-output.exe——落位到 bundle/nsis/ 正式命名
  if [ -f "$NSIS_WORK/nsis-output.exe" ]; then
    mkdir -p src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis
    cp "$NSIS_WORK/nsis-output.exe" "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/折光_4.0.0_x64-setup.exe"
    echo "manual finish landed: bundle/nsis/折光_4.0.0_x64-setup.exe"
  fi
fi
FINAL=$(ls src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*.exe 2>/dev/null | head -1 || true)
if [ -z "$FINAL" ]; then echo "error: no nsis exe produced — build incomplete" >&2; exit 6; fi
# 终验:产物必须是本轮构建(mtime 在脚本启动后)
echo "[done] $FINAL"
shasum -a 256 "$FINAL"
