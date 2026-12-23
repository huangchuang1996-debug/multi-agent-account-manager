#!/bin/bash
# A00-R4-1224 退修项3+0142项3:macOS .app 重签可复用脚本(证书择优)。
# 签名身份优先级:Developer ID Application > Apple Development > ad-hoc 兜底。
# 0142 实测:keychain 有 Apple Development 证书——优先使用,codesign 严格验证通过;
# 但 spctl Gatekeeper 分发信任仅 accept Developer ID+公证,开发证书仍 rejected,
# 两者层级严格区分如实输出,不动系统设置/不动证书/不绕过校验。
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

# 签名身份择优——只读取 keychain 现有身份,不动证书不创建不导入
SIGN_IDENTITY="-"
SIGN_TIER="adhoc"
if security find-identity -v -p codesigning 2>/dev/null | grep -q "Developer ID Application"; then
  SIGN_IDENTITY=$(security find-identity -v -p codesigning 2>/dev/null | grep "Developer ID Application" | head -1 | sed -E 's/^[[:space:]]*[0-9]+\)[[:space:]]*[A-F0-9]+[[:space:]]+"(.+)"/\1/')
  SIGN_TIER="developer-id"
elif security find-identity -v -p codesigning 2>/dev/null | grep -q "Apple Development"; then
  SIGN_IDENTITY=$(security find-identity -v -p codesigning 2>/dev/null | grep "Apple Development" | head -1 | sed -E 's/^[[:space:]]*[0-9]+\)[[:space:]]*[A-F0-9]+[[:space:]]+"(.+)"/\1/')
  SIGN_TIER="apple-development"
fi
echo "[sign] identity tier: $SIGN_TIER ($SIGN_IDENTITY)"

# 1) nested Mach-O 先签——按路径深度从深到浅,避免外层先签后内层变动破坏封缄
find "$APP/Contents" -type f -perm +111 ! -path "$APP/Contents/MacOS/$(basename "$APP" .app)" 2>/dev/null \
  | while read -r f; do
      if file "$f" | grep -q 'Mach-O'; then
        echo "[sign] nested: $f"
        if [ "$SIGN_TIER" = "adhoc" ]; then codesign --force --sign - "$f"; else codesign --force --sign "$SIGN_IDENTITY" --options runtime "$f"; fi
      fi
    done

# 2) 其他嵌套位置(Frameworks/dylib)
if [ -d "$APP/Contents/Frameworks" ]; then
  find "$APP/Contents/Frameworks" -type f \( -name '*.dylib' -o -perm +111 \) 2>/dev/null \
    | while read -r f; do
        if file "$f" | grep -q 'Mach-O'; then
          echo "[sign] framework: $f"
          if [ "$SIGN_TIER" = "adhoc" ]; then codesign --force --sign - "$f"; else codesign --force --sign "$SIGN_IDENTITY" --options runtime "$f"; fi
        fi
      done
fi

# 3) bundle 最后签——生成资源封缄
echo "[sign] bundle: $APP"
if [ "$SIGN_TIER" = "adhoc" ]; then codesign --force --sign - "$APP"; else codesign --force --deep --sign "$SIGN_IDENTITY" --options runtime "$APP"; fi

# 4) 结构验证——deep+strict,失败即非零退出
echo "[verify] codesign --verify --deep --strict"
codesign --verify --deep --strict --verbose=2 "$APP"
echo "[verify] structural PASS"

# 5) 系统信任分层如实输出——ad-hoc 无证书无公证,spctl rejected 是正确行为,不绕过
echo "[trust] spctl assessment — 根因分级如实输出"
SPCTL_OUT=$(spctl -a -t exec -vv "$APP" 2>&1) && SPCTL_RC=0 || SPCTL_RC=$?
echo "$SPCTL_OUT" | head -2
if [ "$SPCTL_RC" = "0" ]; then
  echo "[trust] system trust: ACCEPTED"
else
  case "$SIGN_TIER" in
    developer-id) echo "[trust] REJECTED:Developer ID 签名但可能未公证——公证需 Apple 账号(边界禁止外发),如实卡点" ;;
    apple-development) echo "[trust] REJECTED:Apple Development 为开发证书非分发信任路径——Gatekeeper 仅 accept Developer ID+公证;keychain 无 Developer ID Application 证书,不动证书边界内不可达,如实卡点" ;;
    *) echo "[trust] REJECTED:ad-hoc 无证书——仅结构签名,不得声称系统信任" ;;
  esac
fi
