# PRISM1221-F01 离线测试证据

- 生成时间：2026-12-22 14:20 +0800
- 代码提交：`1fa4da9fac6c1b07f029e686ebb44ebda6fdb602`
- 修复前对照提交：`2a93969b7dfac6975bc05d2ac1ff1cc97e9321a2`（本分支领取回执提交，生产代码等同基线）
- 基线：`960762fb1a909c3acc1384c2b4bdebc9242ea7d1`（`prism1221/integration`）
- 测试文件：`tests/prism-muse-interconnect.test.mjs`
- 约束：只读既有 Git 对象并在内存/临时目录中执行离线测试；未 checkout、未写共享 index、未复制项目树、未构建、未安装、未访问真实设备、真实账号、验证码或生产网络。测试内账号、消息、工单全部为本地虚构样例。

## 结果摘要

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| 静态 Node 正向回归 | 通过，exit 0，`tests 17 / pass 17 / fail 0` | 覆盖九席成员关系、36 对双向消息/工单分列核销、01 主路由正反规则、建单回读与接线出口 |
| 静态 Node 负向对照 | 按预期失败，exit 1 | 将同一最终测试注入修复前对象；失败点是 esbuild 无法解析 `./src/prism-muse-interconnect`（实现不存在） |
| 新增模块 esbuild 打包 | 通过，exit 0 | `esbuild --bundle --platform=node --format=esm`；类型导入全部擦除，模块可独立打包 |
| 改动共用文件语法 | 通过，均 exit 0 | `src/prism-office.ts`、`src/prism-team.ts` esbuild 转换级语法检查 |
| 测试文件语法 | 通过，exit 0 | `node --check` |
| TypeScript `tsc` / 项目构建 | 未运行 | 原始约束禁止编译；类型正确性靠人工逐行复核与运行时行为测试兜底，不能冒充已通过类型检查 |
| Rust `cargo`/`rustc` | 未运行 | 本次无 Rust 改动 |
| 真实设备/生产网络 | 未触碰 | 本证据不代表实机验收；实机步骤见 `night/receipts/F01.md` 待人工清单 |

## 覆盖点

正向覆盖：

- 九席唯一在线时 36 对全部「双端在线」；无任何证据时如实呈现「已连但无消息」，不伪造核销。
- 消息双向核销：请求/回执按方向分列、一一对应；断线重试后按最新轮次核销，重试不算重复。
- 工单往返分列：前向已审结/反向在途互不混淆；在途单优先于历史终态，不误报已核销。
- 01 主路由：入口恒为 01；苏杭汇/PARTYKING星悦里/PARTYKING钜潮荟→02、江南公社→07、海屿季→08、芝小官→09；独审→03、图文→04、竞品→05、统筹→06（仅专用旁聊）。
- 02 共享登录门店须下单前复核（`requiresStoreReverification`）。
- 远端心跳席位计入就绪；本机回显去重不双算。
- 核销工单草案定向唯一端点账号与岗位；路由工单走 01 入口规则并写入 `PRISM-F01-ROUTE` 元行。
- 建单回读：新单计创建、同内容在途计去重不重复计数、读不到即抛错不假装成功。
- 渲染面板含 36 对×双向工单按钮、官方能力边界与待人工说明；紧凑摘要可嵌工单板；同群查找恰好一个才可用。

负向覆盖：

- 离线席位：连接降级离线、派单待人工，系统不另择席位；远端执行端离线同样如实降级。
- 重复端点：同席多账号计重复，绝不自动挑选，核销草案拒绝出单。
- 错席证据：03 冒发的 ack 计错席；派给 03 的 02 核销单即使审结也计错席，不算数。
- 重复证据：同轮重复请求、同方向多张在途工单均计重复，须人工核减。
- 匿名同名：无编号前缀的同名账号不被错认为任何席位。
- 路由拒绝：PARTYKING 不带分店命中两实体待人工澄清；未知门店、缺门店、06 主对话/缺旁聊通道、03 自审、指定目标与规则冲突一律拒绝，绝不猜测。
- 邀请链接与 URL 永远无法构成合法核销标记；`http`/`invite` 字样 token 显式拒绝；自对自标记拒绝。
- 修复前对照对象在同一最终测试下失败，证明测试不是空测。

## 复现方式

在包含该提交的 Git 对象库中执行（不需要 checkout）：

```bash
export F01_SHA=1fa4da9fac6c1b07f029e686ebb44ebda6fdb602
mkdir -p /tmp/f01-replay/src /tmp/f01-replay/tests
git show "$F01_SHA:src/prism-muse-interconnect.ts" > /tmp/f01-replay/src/prism-muse-interconnect.ts
git show "$F01_SHA:tests/prism-muse-interconnect.test.mjs" > /tmp/f01-replay/tests/prism-muse-interconnect.test.mjs
cd /tmp/f01-replay && node tests/prism-muse-interconnect.test.mjs
```

本次实际输出（Node `v26.7.0`，esbuild `0.25.12`）：`tests 17 / pass 17 / fail 0`，exit 0。
