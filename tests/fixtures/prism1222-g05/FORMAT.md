# PRISM1222-G05 样本格式

输入文件 `format` 固定为 `prism-ops-window-audit-input/v1`。全部字段脱敏：不含凭据、链接、顾客原文、手机号或真实路径。

## 顶层

| 字段 | 含义 |
| --- | --- |
| `format` | `prism-ops-window-audit-input/v1` |
| `inputKind` | `offline-fixture` 或 `field-index` |
| `windows` | 连续三个北京时间 10 分钟窗起点，`YYYY-MM-DDTHH:mm+08:00`，须对齐 10 分钟边界 |
| `originalIndex` | 五店机原件索引 |
| `receipts` | 原任务回执，目标 30 条（10 路 × 3 窗） |
| `reports` | 日报/对账，与十路分列，不填 30 格 |
| `accountTotals` | 账号合计，PARTYKING 共用汇总不分摊到 S5/S6 |

## originalIndex

`format` = `prism-five-store-original-index/v1`

| 字段 | 含义 |
| --- | --- |
| `sourceKind` | `five-store-field-original` 或 `offline-fixture` |
| `deviceAlias` | 必须为 `五店机` |
| `indexedAt` | 索引时间 |
| `items[].sha256` | 64 位小写十六进制 |
| `items[].storeId` | S1–S6 |
| `items[].platform` | 抖音来客 / 美团经营宝 |
| `items[].windowStart` | 所属窗 |
| `items[].capturedAt` | 采集时间，须落在该窗内 |
| `items[].member` | 02 / 07 / 08 / 09 |
| `items[].taskId` | `OPS-<slot>-<storeId>` 或带平台后缀 |
| `items[].deviceAlias` | `五店机` |
| `items[].sourceKind` | 与索引来源同类 |

## receipts

| 字段 | 含义 |
| --- | --- |
| `taskId` | 原任务号 |
| `member` | 执行成员。S1/S5/S6=02，S2=07，S3=08，S4=09 |
| `storeId` | S1–S6，禁止 `PARTYKING` 合并口径 |
| `entity` | 实体店名，S5/S6 必须能区分星悦里与钜潮荟 |
| `platform` | 渠道 |
| `deviceAlias` | `五店机` |
| `windowStart` | 所属窗 |
| `checkedAt` | 检查时间，须落在该窗 `[start, start+10min)` |
| `sourceKind` | `member-direct` / `offline-fixture` / `forwarded` / `legacy-job` |
| `originalSha256` | 对应原件索引哈希 |
| `forwarded` | 转发件为 true，不得计入本人实操 |
| `legacyJob` | 旧作业为 true，不得伪归属到本窗 |
| `reviewer` | 必须为 `03` |
| `reviewIndependent` | 必须为 true，且不得与执行成员同号 |
| `live` / `ads` / `reviewStatus` | 开播、投放、评价三态 |
| `storeVerified` | S5/S6 共享登录必须重新验店为 true |
| `usedAccountTotal` | 若用账号合计冒充分店则为 true，判失败 |
| `receiptText` | 可选，`02门店回执 V1` 正文，须与字段一致 |

## 判定

- 离线夹具即使 30 格全齐：`verdict=simulation`，`businessAccepted=false`
- `inputKind=field-index` 但无有效现场原件：`verdict=cannot-verify`
- 本工具永不把离线结果写成业务验收通过
- 报表与账号合计只单列，不填补缺格
