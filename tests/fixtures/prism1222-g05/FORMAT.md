# PRISM1222-G05/H02 样本格式 v2

输入文件 `format` 固定为 `prism-ops-window-audit-input/v2`。全部字段脱敏：不含凭据、链接、顾客原文、手机号或真实路径。v1 只可作为历史材料迁移，不得冒充当前验收。

## 顶层

| 字段 | 含义 |
| --- | --- |
| `format` | `prism-ops-window-audit-input/v2` |
| `inputKind` | `offline-fixture` 或 `field-index` |
| `windows` | 连续三个北京时间 10 分钟窗起点，`YYYY-MM-DDTHH:mm+08:00`，须对齐 10 分钟边界 |
| `machineTransition` | 经核机器切换记录，`schema=ops-fivestore-machine-transition-v1`，必须 `verified`，含切换号、生效时间、核验时间（不得早于生效时间）、证据引用及相异的 `legacy`/`next` 显式机器身份 |
| `originalIndex` | 五店经营原件索引 |
| `receipts` | 原任务回执，目标 30 条（10 路 × 3 窗） |
| `liveSessions` | 可选，脱敏直播优先会话时间窗；与经营执行时间重叠即判抢占 |
| `reports` | 日报/对账，与十路分列，不填 30 格 |
| `accountTotals` | 账号合计，PARTYKING 共用汇总不分摊到 S5/S6 |

`machineTransition.legacy.machineId` 可为 `084`，`machineTransition.next.machineId` 可为 `Lenovo`；二者必须相异，且两端主机匹配凭据不得重叠。`五店机`、`windows`、`storemachine` 等泛称不得充当执行身份。生效前归原机，生效时刻起归 Lenovo。

## originalIndex

`format` = `prism-five-store-original-index/v2`

| 字段 | 含义 |
| --- | --- |
| `sourceKind` | `five-store-field-original` 或 `offline-fixture` |
| `machineTransitionId` | 必须等于顶层 `machineTransition.transitionId` |
| `indexedAt` | 索引时间 |
| `items[].sha256` | 64 位小写十六进制 |
| `items[].storeId` | S1–S6 |
| `items[].entity` | 实体店名 |
| `items[].platform` | 抖音来客 / 美团经营宝 |
| `items[].windowStart` | 所属窗 |
| `items[].businessDay` | 业务日，必须与所属窗一致 |
| `items[].machineId` | 独立执行机器身份，按经核切换时间只能为 `084` 或 `Lenovo` 等显式端点；禁止泛称 |
| `items[].machineTransitionId` | 与顶层切换号一致 |
| `items[].member` | 02 / 07 / 08 / 09 |
| `items[].taskId` | `OPS-<slot>-<storeId>` 或带平台后缀 |
| `items[].authorizationId` | 本次授权号，不可缺 |
| `items[].challengeId` | 一次性挑战号，不可跨窗/跨机重放 |
| `items[].challengeIssuedAt` / `items[].challengeExpiresAt` | 挑战签发与失效时间 |
| `items[].executionStartedAt` | 执行开始时间 |
| `items[].capturedAt` | 采集时间，须落在该窗内、严格晚于挑战签发、不晚于回执检查时间和挑战失效时间，且属于对应机器执行轨 |
| `items[].sourceKind` | 现场必须为 `five-store-field-original`，夹具必须为 `offline-fixture`；未知或缺失拒绝 |

## receipts

| 字段 | 含义 |
| --- | --- |
| `receiptId` | 回执编号，不得重复 |
| `taskId` | 原任务号 |
| `member` | 执行成员。S1/S5/S6=02，S2=07，S3=08，S4=09 |
| `storeId` | S1–S6，禁止 `PARTYKING` 合并口径 |
| `entity` | 实体店名，S5/S6 必须能区分星悦里与钜潮荟 |
| `platform` | 渠道 |
| `businessDay` | 业务日，不可缺且不得错日 |
| `machineId` / `machineTransitionId` | 独立机器身份与切换号；不得用 `五店机/windows` 泛称通配 |
| `authorizationId` / `challengeId` | 授权号与一次性挑战号，均不可缺 |
| `challengeIssuedAt` / `challengeExpiresAt` / `executionStartedAt` | 挑战签发、失效和执行开始时间；执行必须在挑战有效期内 |
| `originalGroupId` | 原派单群引用 |
| `dispatchMessageId` / `receiptMessageId` / `originalReadbackMessageId` | 原群派单、回执、原件回读引用，三者不可缺且不得互相复用 |
| `windowStart` | 所属窗 |
| `checkedAt` | 检查时间，须落在该窗 `[start, start+10min)` 且早于挑战失效时间 |
| `sourceKind` | 已知直接来源：现场 `member-direct`，夹具 `offline-fixture`。未知、缺失、非直接来源一律拒绝 |
| `originalSha256` | 对应原件索引哈希，且原件来源、授权、挑战、机器、业务日须与回执一致 |
| `forwarded` | 转发件为 true，不得计入本人实操 |
| `legacyJob` | 旧作业为 true，不得伪归属到本窗 |
| `reviewer` | 必须为 `03` |
| `reviewIndependent` | 必须为 true，且不得与执行成员同号 |
| `independentReview` | 必须明示 `passed`。`failed`、缺失或未知即使 03 且 independent true 也拒绝 |
| `live` / `ads` / `reviewStatus` | 开播、投放、评价三态 |
| `storeVerified` | S5/S6 共享登录必须重新验店为 true |
| `usedAccountTotal` | 若用账号合计冒充分店则为 true，判失败 |
| `receiptText` | 可选，`02门店回执 V1` 正文，须与字段一致 |

## 机器切换与串行规则

- 切换生效前：`084` 执行；生效时刻起：`Lenovo` 执行。错机、第三台机器、泛称、切换号不符均失败。
- 同一店/平台/业务日/窗不得重复接单；切换前后用两台机器重复接同一格也失败。
- 挑战号、回执号、原件哈希不得重放。
- PARTYKING S5/S6 共用登录必须串行：`executionStartedAt` 到 `checkedAt` 的时间区间不得重叠，边界相接不视为重叠。
- `liveSessions` 中未结束直播优先会话与同机经营执行时间重叠，判 `live-preemption`。

## 判定

- 离线夹具即使 30 格全齐：`verdict=simulation`，`businessAccepted=false`
- `inputKind=field-index` 但无有效现场原件：`verdict=cannot-verify`
- 本工具永不把离线结果写成业务验收通过
- 报表与账号合计只单列，不填补缺格
