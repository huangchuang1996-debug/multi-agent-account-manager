#!/bin/bash
# A00-R4-1224 退修项3:iOS 无签名可组装产物可复用构建脚本。
# C24-G06: 旧入口保持失败关闭，并提供 --precheck 明确指向真实入口 build-ios-ipa.sh。
# 不启动构建、签名或安装，不绕过系统策略。
set -euo pipefail
cd "$(dirname "$0")/.."

for ARG in "$@"; do
  case "$ARG" in
    --precheck|--help|-h) ;;
    *)
      echo "error: unknown arg $ARG" >&2
      exit 2
      ;;
  esac
done

echo "error: 本脚本已被 build-ios-ipa.sh 取代(xcode-script cli-options 依赖不可达)——请改用 scripts/build-ios-ipa.sh" >&2
echo "  预检: bash scripts/build-ios-ipa.sh --precheck" >&2
echo "  旧入口不得再被当作可用构建路径，也不得把失败误读为已产出安装包" >&2
exit 2
