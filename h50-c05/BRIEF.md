# h50-c05 低内存多日恢复联测 · 简报

## 交付物
| 文件 | 说明 |
|---|---|
| `low-memory-recovery.mjs` | 独立模块，零依赖，不联网，所有外部能力经注入端口 |
| `low-memory-recovery.test.mjs` | `node:test`，20 个用例，全部使用虚构内存端口 |
| `BRIEF.md` | 本简报 |

## 设计要点
- **隔离**：`scope = day/storeId/platform/taskId`，各字段 `encodeURIComponent` 后拼 key（`a/b`+`p` 与 `a`+`b/p` 不碰撞）。每个 scope 独立游标、独立进程内锁、独立回滚。
- **异步分页迭代**：`iterate(scope)` 是 async generator，逐页产出 `page` 事件，最后一个 `done` 事件带结果。`recoverScope` 负责排空；`iterateDays` / `recoverRange` 按日顺序跑，天数会排序去重并设上限。
- **限驻留页**：生产者预取，页数受两层信号量约束：全局 `maxResidentPages` 和单 scope `maxResidentPagesPerScope`。从取页开始（含在途）到“幂等写入并持久化游标”之后才释放。设为 1 时严格串行。
- **持久化游标**：`cursorStore` 做 CAS（rev）。游标只在本页幂等写入成功之后才推进，所以崩溃只会重放一页，不会丢数据。状态体积有常数上界：`recentCursors` 窗口、游标长度上限和 scope 字段长度上限共同决定，与数据量无关。
- **幂等写入**：条目 key 为 `scopeKey|id`，页 key 为 `scopeKey@cursorIn`。sink 对已存在的条目跳过，对已提交过的页返回 `replay=true`。页内重复 id 会先去重。
- **租约 + epoch 围栏**：每次认领 epoch 加 1，租约未过期时他人认领会抛 `SCOPE_BUSY`。过期后可接管，sink 用 `STALE_FENCE` 拒绝僵尸写者，僵尸方返回 `SCOPE_CONFLICT`，且不覆盖新持有者的状态。
- **取消**：以 `AbortSignal` 为准，在页边界生效。拉取中被取消的页不提交，游标不动。消费者提前 `break` 会释放资源，状态落为 `cancelled`。
- **回滚**：两阶段可重入。先写 `rolling_back`，再调 `sink.revertScope`，最后落 `rolled_back` 并清游标。中途失败时 `run` 抛 `ROLLBACK_PENDING`，必须重试回滚。单页写入失败会先调 `revertPage` 补偿，游标不前进。
- **怎样判断真结束**（全部满足才写 `complete`）：
  1. 最后一页同时满足 `end === true` 且 `nextCursor == null`。
  2. 最后一页已提交。
  3. 若来源提供 `expectedTotal` 且 sink 提供 `count`，两者必须相等，proof 记录 `total-match`。
  
  不算结束的情况：
  - 空页但有 `nextCursor`：继续翻页；连续空页超限抛 `EMPTY_PAGE_STALL`。
  - 无 `nextCursor` 也无 `end`（疑似截断）：`END_AMBIGUOUS`，先重试，仍不行则 `failed`。
  - `end=true` 却带 `nextCursor`：`END_CONTRADICTION`。
  - 总量不符：`end_unverified`，游标停在末页，核实后重放末页再判。
  - 取消、失败：永远不是 `complete`。
  
  已完成的 scope 再跑直接返回 `alreadyComplete`，零拉取。
- **重复页**：
  - 整页都被 sink 跳过：记 `duplicatePages`；连续超限抛 `DUPLICATE_LOOP`。
  - `nextCursor` 回到近期已见游标：抛 `CURSOR_LOOP`，该页不提交。
  - 崩溃重放：`replay` 单独计数，不算重复页。

## 有界内存可验证指标
`recoverer.metrics()` 返回：
- 驻留：`residentPages`、`peakResidentPages`、`peakScopeResidentPages`、`residentItems`、`peakResidentItems`
- 状态体积：`maxStateBytes`
- 并发：`peakActiveScopes`
- 页与条目计数：`pagesCommitted`、`pagesReplayed`、`pagesDuplicate`、`pagesEmpty`、`itemsWritten`、`itemsSkipped`、`itemsInPageDuplicates`
- 重试与补偿：`fetchRetries`、`commitRetries`、`compensations`、`compensationFailures`
- 终态：`scopesCompleted`、`scopesCancelled`、`scopesFailed`、`rollbacks`
- 上界：`bounds`

`recoverer.verifyBounds()` 返回 `{ok, violations, idle}`，检查项为：
- 峰值页数不超过全局和单 scope 上限
- 峰值条目数 ≤ `maxResidentPages × pageSize`
- 状态字节 ≤ `stateByteBound`
- 空闲时驻留清零

用例中 4 万条、400 页（`pageSize=100`，`maxResidentPages=2`）实测：`peakResidentPages ≤ 2`，`peakResidentItems ≤ 200`，`maxStateBytes < 2048`，结束后驻留为 0。

## 测试结果
命令（只在本目录运行）：`node --test low-memory-recovery.test.mjs`（Node v26.7.0）

结果：**tests 20 / pass 20 / fail 0**。连跑 6 次均全绿，单次约 2–4 秒。

| 覆盖面 | 用例 |
|---|---|
| scope 隔离与校验 | scope 四元组、非法输入、配置与端口校验 |
| 基本恢复、真结束证明 | 基本恢复；空页/缺 end/矛盾/总量不符；空数据合法结束 |
| 驻留上限与有界指标 | 上限=1 串行；上限=3 预取；4 万条常数上界；并发 5 个 scope 共享全局预算 |
| 多日断点 | 乱序重复天数、第二天中途取消、恢复时首日零拉取、第二天从持久化游标续；失败日 stop/continue |
| 重复页 | 整页重放；`DUPLICATE_LOOP`；页内去重；`CURSOR_LOOP` |
| 崩溃与围栏 | 崩溃于写入后、存游标前；租约内 `SCOPE_BUSY`；过期接管并幂等重放；僵尸写者被围栏拒绝 |
| 取消再恢复 | 拉取中取消；开始前取消；消费者提前 `break` |
| 回滚 | 只回滚目标日；回滚后重做；回滚中途失败 + `ROLLBACK_PENDING`；半页补偿 |
| 重试与非法页 | 瞬时错误重试、永久错误不重试；过大页、缺 id |

## 已知边界（实话）
- “驻留页”按本模块持有的页对象计数。来源在 `fetchPage` 内部的瞬时内存、sink 自身的存储，不在口径内。`PAGE_TOO_LARGE` 只能在页返回之后拒绝，无法阻止来源已经分配的内存。
- 全局预算由预取缓冲占用。若调用方让某个 `iterate` 长时间不拉取，其缓冲会一直占着全局槽位，使其他 scope 等待。设计上由单 scope 上限来约束，调用方应及时消费或终止迭代。
- 写入幂等依赖 sink 按 key 去重和围栏语义（见模块头契约）。本模块只验证契约的使用方式，不保证任何真实存储满足它。
- 回滚粒度是“整个 scope”，没有做到检查点级部分回滚（那需要持久化页账本，会破坏常数状态体积）。
- 租约 / 时钟全部由注入的 `clock` 提供；`sleep` 默认空操作，不使用真实定时器，所以没有验证真实退避时序。

## 未接线项
1. 真实 `source` / `sink` / `cursorStore` 适配器（含真实存储的 CAS、`STALE_FENCE` 围栏、`revertScope`、`count`）。
2. 真实时钟、退避 `sleep` 和租约续期（长时间单页处理期间的租约心跳）。
3. 调度入口（谁触发、几个 scope 并发、`AbortSignal` 的来源）。
4. 指标出口（目前只有 `metrics()` 快照，未接任何监控或日志）。
5. 真实业务的 scope 字段规则（如 `platform` 枚举）、条目 `id` 的取值规则，以及 `expectedTotal` 对应的真实来源字段。
6. 跨进程场景下的集成验证：本次只用同进程内的两个 recoverer 实例加共享内存 store 来模拟。
