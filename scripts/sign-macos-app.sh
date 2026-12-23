#!/bin/bash
# A00-R4-1224-0238:无凭据隔离重签——不使用任何用户证书。
# ad-hoc 是 Apple 官方支持的本地签名形式;结构验证与系统信任分层如实输出。
# 不动系统设置/不动证书/不公证/不绕过校验;spctl rejected 为预期如实行为。
set -euo pipefail

APP="${1:?usage: sign-macos-app.sh <path-to.app>}"

if [ ! -d "$APP/Contents" ]; then
  echo "error: not an app bundle: $APP" >&2
  exit 2
fi

echo "[sign] target: $APP"

# 0238:无凭据隔离——固定 ad-hoc,不查询不选择不使用任何用户证书
SIGN_TIER="adhoc"
echo "[sign] identity tier: adhoc (credential-less isolation — user certificates intentionally unused)"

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
echo "[trust] spctl assessment — 根因分级如实输出"
SPCTL_OUT=$(spctl -a -t exec -vv "$APP" 2>&1) && SPCTL_RC=0 || SPCTL_RC=$?
echo "$SPCTL_OUT" | head -2
if [ "$SPCTL_RC" = "0" ]; then
  echo "[trust] system trust: ACCEPTED"
else
  echo "[trust] REJECTED:ad-hoc 无凭据签名——仅结构完整,不得声称系统信任;分发信任需 Developer ID+公证,本仓库边界内不可达,如实卡点"
fi
