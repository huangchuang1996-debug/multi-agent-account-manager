#!/usr/bin/env bash
# Distribution gate (R2-F12): shipped copy must not point at the upstream
# author's community / sponsor channels. Covers src/ (incl. locales),
# website, READMEs, community.json and sync-server README.
# Deliberately NOT flagged: upstream attribution in README, the
# com.ldjx.accountmanager identifier/data-dir namespace, generic social
# platform names (e.g. a "telegram" CSS tile class), anti-scam warnings.
set -u
cd "$(dirname "$0")/.." || exit 1

paths=(src website public index.html README.md README.en.md community.json sync-server/README.md)
existing=()
for p in "${paths[@]}"; do
  [ -e "$p" ] && existing+=("$p")
done

pattern='github\.com/ldjx7|ghcr\.io/ldjx7|ldjx7/|t\.me/|telegram\.me/|1134249277|QQ ?群|微信群|微信交流群|Telegram ?群|支付宝二维码|微信支付二维码|币安支付|Binance Pay|Alipay QR|WeChat Pay QR|Token ?赞助'

if grep -rniE "$pattern" "${existing[@]}"; then
  echo "::error::Upstream-author distribution reference found; releases must point at the fork only."
  exit 1
fi
echo "distribution gate: clean (${existing[*]})"
