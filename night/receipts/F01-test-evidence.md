# PRISM1221-F01 离线测试证据

- 第一轮生成时间：2026-12-22 14:20 +0800（17 项）
- 本轮更新时间：2026-12-22 15:55 +0800（QA R76-1548 收紧后 26 项）
- 当前代码提交：`9fed92b89836f903e65caaa965ab370a96ab3fdb`
- 修复前对照提交：`2a93969b7dfac6975bc05d2ac1ff1cc97e9321a2`（本分支领取回执提交，生产代码等同基线）
- 基线：`960762fb1a909c3acc1384c2b4bdebc9242ea7d1`（`prism1221/integration`）
- 测试文件：`tests/prism-muse-interconnect.test.mjs`
- 约束：只读既有 Git 对象并在内存/临时目录中执行离线测试；未 checkout、未写共享 index、未复制项目树、未构建、未安装、未访问真实设备、真实账号、验证码或生产网络。测试内账号、消息、工单全部为本地虚构样例。

## 本轮 QA 打回与修复对应（R76-1548）

| QA 指出假阳性 | 修复 | 对应测试 |
| --- | --- | --- |
| L485 两个在线端点即标 connected，无原生证据 | 连接态默认 `unknown`；唯有观测到同线程有序 done 消息往返（任一方向 verified）才升级 `native-proven`，且明示该实证非官方配对读回 | 假阳性1：36 对全 unknown、nativeProven=0 |
| L367 在途请求+done 回执可核销 | 请求本身必须 done；在途请求一律 pending，任何回执不提前核销 | 假阳性2 |
| L367 早于请求的 ack 可核销 | 回执必须严格晚于请求；同时刻亦无法证明时序 | 假阳性3（早于+同时刻） |
| （同族）跨线程 ack 可核销 | 请求与回执必须同一线程 | 假阳性4 |
| L409 审结单本身即核销 | 审结单不再算证据；须目标席同 token `lane=work-order kind=ack` 独立回执，严格晚于工单创建且 done | 假阳性5/6/7、重开新轮测试 |
| Protect 06 | 涉 06 对子不提供群探针按钮与核销单草案；扫描保持事实性；06 对子默认 unknown 须人工旁聊核对 | 06 保护测试 |

## 结果摘要

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| 静态 Node 正向回归 | 通过，exit 0，`tests 26 / pass 26 / fail 0` | 含全部假阳性逐项、完好往返、06 保护、重开新轮隔离 |
| 入库对象重跑 | 通过，exit 0，26/26 | 从代码提交对象提取后重跑，证明入库内容正确 |
| 静态 Node 负向对照 | 按预期失败，exit 1 | 同一最终测试注入修复前对象；esbuild 无法解析 `./src/prism-muse-interconnect` |
| 新增模块 esbuild 打包 | 通过，exit 0 | 类型导入全部擦除，模块可独立打包 |
| 改动共用文件语法 | 通过，均 exit 0 | `src/prism-office.ts`、`src/prism-team.ts` 本轮无改动（沿用首轮） |
| 测试文件语法 | 通过，exit 0 | `node --check` |
| TypeScript `tsc` / 项目构建 / cargo | 未运行 | 原始约束禁止编译；不冒充已通过类型检查 |
| 真实设备/生产网络 | 未触碰 | 本证据不代表实机验收 |

## 核销硬条件（本轮收紧后）

- 消息方向：同一线程 + 请求 done + 回执严格晚于请求 + 回执 done，缺一不计 verified；同轮重复计重复，错席优先，断线重试按最新 token 轮次。
- 工单方向：在途唯一者优先；审结单必须另有目标席在同群发出的同 token 独立回执（严格晚于工单创建、done）才计 verified；缺证/错 token/时序不成立/旧轮回执一律不计。
- 连接态：默认 `unknown`（双端在线不等于原生互通）；`native-proven` 仅来自观测到的有序消息往返，非官方配对读回。

## 覆盖点（在首轮基础上新增）

假阳性逐项：双端在线无证据 unknown；在途请求+done ack 不核销；早于/同时刻 ack 不核销；跨线程 ack 不核销；done 单无回执不核销；错 token/时序不成立/在途回执不核销；错席回执计错席、重复回执计重复；重开新轮旧回执不顶用、在途新单优先。

完好往返：双向同线程有序 done 消息对 + 双向审结工单各配独立回执 → 四列 verified、连接 native-proven、整体 verified。

06 保护：`musePairGroupProbeAllowed` 涉 06 为 false；面板 28 个可复制探针对（36−8 个涉 06）；涉 06 核销单草案拒绝；协调路由仍仅限 `06-independent-sidechat`。

首轮覆盖（成员关系、匿名同名、离线/重复端点、路由正反、建单回读、渲染、远端心跳、本机回显去重）保持有效，未因收紧回退。

## 复现方式

```bash
export F01_SHA=9fed92b89836f903e65caaa965ab370a96ab3fdb
mkdir -p /tmp/f01-replay/src /tmp/f01-replay/tests
git show "$F01_SHA:src/prism-muse-interconnect.ts" > /tmp/f01-replay/src/prism-muse-interconnect.ts
git show "$F01_SHA:tests/prism-muse-interconnect.test.mjs" > /tmp/f01-replay/tests/prism-muse-interconnect.test.mjs
cd /tmp/f01-replay && node tests/prism-muse-interconnect.test.mjs
```

本次实际输出（Node `v26.7.0`，esbuild `0.25.12`）：`tests 26 / pass 26 / fail 0`，exit 0。
