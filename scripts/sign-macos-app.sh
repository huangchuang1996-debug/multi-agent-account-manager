#!/bin/bash
# A00-R4-1224 退修项3:macOS .app ad-hoc 重签可复用脚本。
# 背景:tauri 打包未执行重签,产物保留 cargo 链接期 linker-signed 占位签名,
# 该占位无资源封缄,codesign --verify --deep --strict 报
# "code has no resources but signature indicates they must be present"。
# 本脚本按 Apple 官方推荐顺序从内到外重签:
#   nested Mach-O(如 sing-box)先签 → bundle 最后签(codesign 自动生成资源封缄)。
# 不绕过任何系统校验:ad-hoc 是官方支持的本地签名形式;
# 结构验证(codesign --verify)与系统信任(spctl,需证书+公证)严格分层如实输出。
set -euo pipefail

APP="${1:?usage: sign-macos-app.sh <path-to.app>}"

if [ ! -d "$APP/Contents" ]; then
  echo "error: not an app bundle: $APP" >&2
  exit 2
fi

echo "[sign] target: $APP"

# 1) nested Mach-O 先签——按路径深度从深到浅,避免外层先签后内层变动破坏封缄
find "$APP/Contents" -type f -perm +111 ! -path "$APP/Contents/MacOS/$(basename "$APP" .app)" 2>/dev/null \
  | while read -r f; do
      if file "$f" | grep -q 'Mach-O'; then
        echo "[sign] nested: $f"
        codesign --force --sign - "$f"
      fi
    done

# 2) 其他嵌套位置(Frameworks/dylib)
if [ -d "$APP/Contents/Frameworks" ]; then
  find "$APP/Contents/Frameworks" -type f \( -name '*.dylib' -o -perm +111 \) 2>/dev/null \
    | while read -r f; do
        if file "$f" | grep -q 'Mach-O'; then
          echo "[sign] framework: $f"
          codesign --force --sign - "$f"
        fi
      done
fi

# 3) bundle 最后签——生成资源封缄
echo "[sign] bundle: $APP"
codesign --force --sign - "$APP"

# 4) 结构验证——deep+strict,失败即非零退出
echo "[verify] codesign --verify --deep --strict"
codesign --verify --deep --strict --verbose=2 "$APP"
echo "[verify] structural PASS"

# 5) 系统信任分层如实输出——ad-hoc 无证书无公证,spctl rejected 是正确行为,不绕过
echo "[trust] spctl assessment (expected: rejected without developer certificate — informational only)"
if spctl -a -t exec -vv "$APP" 2>&1; then
  echo "[trust] system trust: ACCEPTED"
else
  echo "[trust] system trust: REJECTED (no developer cert / not notarized — structural signing unaffected)"
fi
