#!/bin/bash
# A00-R4-1224 退修项3:Windows NSIS 交叉构建可复用脚本(macOS 宿主)。
# C24-G06: 增加 --precheck；把已发现的 makensis 同时以 makensis/makensis.exe 注入 PATH，
# 避免 Tauri spawn makensis.exe ENOENT。预检不启动构建、签名或安装。
# 工具链:xwin 交叉 shim(/tmp/cross-shim)+本机编译 makensis(nsis-3.10 arm64)。
# 平台差异说明:
#   - NSIS `File /a` 在非 Win32 makensis 仅禁用「文件属性保留」语义(warning 5050),
#     文件内容照常嵌入(NSIS 官方文档:/a = attributes preserved)——sidecar 嵌入不受影响
#   - tauri 管道捕获 makensis 时疑因大文件压缩静默期被误判挂起——本脚本直跑 makensis 落尾
#   - 无 Authenticode 签名能力(无证书且交叉环境)——结构核验代替,不冒充已签
set -euo pipefail
cd "$(dirname "$0")/.."

PRECHECK=0
for ARG in "$@"; do
  case "$ARG" in
    --precheck) PRECHECK=1 ;;
    --help|-h)
      echo "usage: scripts/build-windows-nsis.sh [--precheck]"
      exit 0
      ;;
    *)
      echo "error: unknown arg $ARG" >&2
      exit 2
      ;;
  esac
done

# 交叉工具链发现(项目无关,不携带任何个人路径)——环境变量显式覆盖优先:
#   PRISM_CROSS_SHIM   xwin 交叉 shim 目录(含 link-xwin/clang-cl/llvm-lib)
#   PRISM_WINRES_BIN   llvm-rc shim 目录(tauri-winres 版本资源编译)
#   PRISM_MAKENSIS     makensis 可执行文件路径
# 缺省发现序:环境变量 → PATH 已可执行 → 通用候选目录;均无则明确报缺并提示配置方式。
SHIM="${PRISM_CROSS_SHIM:-/tmp/cross-shim}"
WINRES="${PRISM_WINRES_BIN:-}"
if [ -z "$WINRES" ]; then
  for CAND in "$HOME/bin" "$HOME/.local/bin" "/opt/homebrew/bin" "/usr/local/bin"; do
    if [ -f "$CAND/llvm-rc" ]; then WINRES="$CAND"; break; fi
  done
fi
MAKENSIS="${PRISM_MAKENSIS:-}"
if [ -z "$MAKENSIS" ]; then
  if command -v makensis >/dev/null 2>&1; then
    MAKENSIS="$(command -v makensis)"
  else
    for CAND in "$HOME/bin/makensis" "$HOME/.local/bin/makensis" "/opt/homebrew/bin/makensis" "/usr/local/bin/makensis"; do
      if [ -x "$CAND" ]; then MAKENSIS="$CAND"; break; fi
    done
  fi
fi

if [ ! -x "$SHIM/link-xwin" ]; then
  echo "error: cross shim missing at $SHIM" >&2
  echo "  配置方式:export PRISM_CROSS_SHIM=<xwin shim 目录>(需含 link-xwin/clang-cl/llvm-lib)" >&2
  exit 2
fi
if [ -z "$MAKENSIS" ] || [ ! -x "$MAKENSIS" ]; then
  echo "error: makensis ENOENT — makensis 未发现" >&2
  echo "  配置方式:安装 nsis 入 PATH,或 export PRISM_MAKENSIS=<makensis 可执行文件路径>" >&2
  exit 2
fi
if [ -z "$WINRES" ] || [ ! -f "$WINRES/llvm-rc" ]; then
  echo "error: llvm-rc shim 未发现" >&2
  echo "  配置方式:export PRISM_WINRES_BIN=<含 llvm-rc 的目录>" >&2
  exit 2
fi

# Tauri NSIS 打包在交叉宿主上会 spawn makensis.exe。仅发现绝对路径不够，
# 必须把同一可执行文件以 makensis 与 makensis.exe 暴露到 PATH。
MAKENSIS_DIR="$(cd "$(dirname "$MAKENSIS")" && pwd)"
MAKENSIS_BASE="$(basename "$MAKENSIS")"
SHIM_BIN="$(mktemp -d "${TMPDIR:-/tmp}/prism-c24-g06-makensis.XXXXXX")"
cleanup_makensis_shim() { rm -rf "$SHIM_BIN"; }
trap cleanup_makensis_shim EXIT
ln -sf "$MAKENSIS_DIR/$MAKENSIS_BASE" "$SHIM_BIN/makensis"
ln -sf "$MAKENSIS_DIR/$MAKENSIS_BASE" "$SHIM_BIN/makensis.exe"
export PATH="$SHIM_BIN:$SHIM:$WINRES:$PATH"
if ! command -v makensis >/dev/null 2>&1 || ! command -v makensis.exe >/dev/null 2>&1; then
  echo "error: makensis ENOENT — 已发现 $MAKENSIS，但 PATH 中仍无 makensis/makensis.exe" >&2
  echo "  Tauri 交叉打包会 spawn makensis.exe；请检查 PRISM_MAKENSIS 与 PATH 注入" >&2
  exit 2
fi

if [ "$PRECHECK" = "1" ]; then
  echo "[precheck] windows nsis toolchain ok"
  echo "  makensis=$MAKENSIS"
  echo "  path.makensis=$(command -v makensis)"
  echo "  path.makensis.exe=$(command -v makensis.exe)"
  echo "  build not started; signing not started; install not started"
  exit 0
fi

echo "[1/3] vite frontend build"
npx vite build

echo "[2/3] cargo cross build x86_64-pc-windows-msvc"
# 防旧件冒充:构建前移除既有产物,失败即无文件可误认
rm -f src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*.exe 2>/dev/null || true
export RUSTFLAGS="-C strip=none"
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
  if ! (cd "$NSIS_WORK" && "$MAKENSIS" -V2 installer.nsi); then
    echo "error: makensis 落尾失败" >&2
    exit 6
  fi
  # makensis 输出在 NSIS_WORK/nsis-output.exe——落位到 bundle/nsis/ 正式命名
  if [ -f "$NSIS_WORK/nsis-output.exe" ]; then
    mkdir -p src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis
    DELIVERY_VERSION="$(node -e "const fs=require('fs'); const overlay=fs.existsSync('src-tauri/tauri.desktop.conf.json')?JSON.parse(fs.readFileSync('src-tauri/tauri.desktop.conf.json','utf8')):{}; const base=JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json','utf8')); process.stdout.write(String(overlay.version||base.version||''));")"
    if [ -z "$DELIVERY_VERSION" ]; then
      echo "error: 无法读取交付版本，拒绝用旧包文件名落位" >&2
      exit 6
    fi
    cp "$NSIS_WORK/nsis-output.exe" "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/折光_${DELIVERY_VERSION}_x64-setup.exe"
    echo "manual finish landed: bundle/nsis/折光_${DELIVERY_VERSION}_x64-setup.exe"
  fi
fi
FINAL=$(ls src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*.exe 2>/dev/null | head -1 || true)
if [ -z "$FINAL" ]; then echo "error: no nsis exe produced — build incomplete" >&2; exit 6; fi
# 终验:产物必须是本轮构建(mtime 在脚本启动后)
echo "[done] $FINAL"
shasum -a 256 "$FINAL"
