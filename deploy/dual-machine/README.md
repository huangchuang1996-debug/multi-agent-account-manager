# Lenovo + 084 双机部署与路由验证清单（H09）

本目录只定义离线可复核的验收口径。它不保存主机地址、账号、凭据、真实出口值，也不表示 Lenovo 或 084 当前可用；`deploymentClaimed` 恒为 `false`，`serverAvailability` 恒为 `unverified`。

## 范围

- 目标机只有 `lenovo` 与 `084`。
- 明确排除 `105` 训练机、新版七云训练机，以及旧七云 `01/02/03/04/05/10/11` 作为本轮部署目标。
- 旧七云 56 项仍保留在 187 项历史验收分母中，不能用旧机证据替代双机新目标；双机清单是补充门槛，不把 187 项总数改成别的数字。

## 路由矩阵

| 流量类别 | Lenovo+084 联通 | 双机分离 | 失败策略 |
| --- | --- | --- | --- |
| `merchant-domestic` 商家国内 | `084` | `local-direct` | 联通态直连、unknown、错配、过期即阻断 |
| `overseas` 国外目的地 | `vultr` | `vultr` | 禁止静默直连 |
| `muse` | `vultr` | `vultr` | 禁止静默直连 |
| `prism` 折光控制/同步 | `vultr` | `vultr` | 禁止静默直连 |

证据必须是应用/业务进程级回读，不接受整机路由变更。清单中出现 `netsh`、`iptables`、`pfctl`、`ip route`、`route add/delete/change`、默认网关或默认路由变更文本时，离线门禁失败关闭。

## 离线输入

未来获授权后，由操作员在仓库外导出 `prism-dual-machine-readonly-v1` JSON。每台机器必须带来：主机身份、独立管理通道、真实进程与 PID、制品版本和 64 位 SHA-256、签名/可安装证据、备份/恢复能力、回退版本和 SHA-256、`inFlightWrites=0`，以及四路流量各自的新鲜 `evidenceId/observedAt/observedEgress`。

本地只验证输入材料：

```bash
node scripts/prism-dual-machine-route-check.mjs --inventory /path/to/prism-dual-machine-readonly-v1.json --json
```

`ok=true` 也只表示离线材料满足门槛，绝不表示已部署或服务器可用。缺输入、缺证据、错出口、旧机混入、签名不可用或含敏感文本时必须失败关闭。

## 回滚

不臆造固定生产 apply 顺序。批准文件必须显式记录实际 `applyOrder`，且只含 `lenovo`、`084` 各一次；回滚顺序必须是其精确逆序。阶段固定为：

1. 冻结写入和扩面，确认在途写清零；
2. 采集双机当前版本、进程、备份与四路路由矩阵；
3. 按逆序逐机恢复上一制品并回读版本、哈希、进程、健康与四路证据；
4. 恢复后重新验证完整路由矩阵，禁止沿用回滚前缓存；
5. 全部通过才解除冻结；任一失败保持停止扩面并保留独立管理通道。

生成离线回滚骨架：

```bash
node scripts/prism-dual-machine-route-check.mjs --rollback-plan lenovo,084 --json
```
