# PRISM1222-H04 离线测试证据

- 基线：`ed01fcc058f186d8b1b48a9f8e29f474513915b3`（F04 `459501072df6b4c2a0ad12911a57c2368e16efec` + G07 `4f22c198b65c5c74b1fdef861be0498d6dd86310` 对象层合并）
- 生产实现提交：`7f41abc607a0a0d254fd62ae8a993c17a1467591`
- 测试提交：`39f2be19f3e7a9577d67029872a8d9859a3879b9`
- 执行环境：桌面 Local SWE-2.1 Max，Node `--experimental-strip-types`，测试文件仅从 `/tmp/prism-h04-author` 的授权临时执行副本读取；未 checkout、clone、构建、安装、登录或接触真实设备/云。
- 结果：**70/70 pass，0 fail**。

## 覆盖拆分

| 范围 | 结果 |
|---|---:|
| H04 手机集成、生产接线、设备台调用链、调度调用链 | 12/12 pass |
| G07 既有黑屏/双端/收尾/补采/显示器契约 | 15/15 pass |
| F04 竞品设备、帧、样本、恢复、面板、端到端 | 16/16 pass |
| 受影响 D01/D02/巡检/ops-status 回归 | 27/27 pass |
| 合计 | **70/70 pass** |

## 实际命令

```sh
cd /tmp/prism-h04-author && node --experimental-strip-types --test  tests/prism-h04-phone-integration.test.mjs  tests/prism-h04-production-wiring.test.mjs  tests/prism-h04-devices-integration.test.mjs  tests/prism-h04-schedule-integration.test.mjs  tests/prism-g07-collect-session.test.mjs  tests/prism-mobile-competitor-f04.test.mjs  tests/prism-mobile-competitor-f04-integration.test.mjs  tests/prism-mobile-competitor-f04-caller.test.mjs  tests/prism-mobile-competitor-f04-devices.test.mjs  tests/prism-mobile-competitor-f04-panel-recovery.test.mjs  tests/prism-ops-report-d02-caller.test.mjs  tests/prism-ops-schedule-d01.test.mjs  tests/prism-ops-schedule-ui.test.mjs  tests/prism-ops-status-backend-contract.test.mjs  tests/prism-ops-status-caller.test.mjs  tests/prism-ops-status-packaging-contract.test.mjs
```

## 红绿记录

- 初版生产接线测试红灯：`src-tauri/src/prism_devices.rs` 缺 `--turn-screen-off` / `--no-power-on` / `g07-observe` / `g07-stop-projection` / `g07-wrap-home`。
- F04 设备台回归先暴露行为变化：直接 `claim` 不再可信，必须先 `g07-observe` 读真实连接/锁屏；测试已按 H04 语义更新并加锁屏反向断言。
- H04 设备台调用链测试曾红灯：领取时后端观测未写入前端 `g07System`，启动闸门报“缺后端手机系统观测”；已在生产代码修复后转绿。
- 原 G07 静态接线期望内存 `tickStoredG07RetriesIfObserved` 直接出现在调度层；H04 已改为持久化 `tickPersistedG07Retries`，桥内仍复用原 tick，测试按真实持久化链更新。

## 完整输出

```text
✔ panel off while unlocked is not lock and not offline (0.795333ms)
✔ bright rebound, lock, stale frame, foreground leave, private, dual loss stop (0.25025ms)
✔ fake black panel, two scrcpy instances, second controller, unknown screen fail closed (0.249375ms)
✔ Mate50 mirror is gated; other models are not (0.168583ms)
✔ wrap-up homes only when safe; otherwise records reason and never late-homes (0.290625ms)
✔ missing connection retry: 29:59 wait, 30:00 run, no early run, one retry only (0.742166ms)
✔ retry skips revoke, lock is not disconnect, dual executor does not double run (0.342ms)
✔ cross-day keeps original business day; restart uses persisted nextDueAt (0.258333ms)
✔ tick merge does not busy-wait or rerun the full batch (0.421833ms)
✔ display idle 600s AC/DC, policy refuse, live priority, idempotent (0.382833ms)
✔ real call sites are wired and F04 conflict is explicit (0.991375ms)
✔ owner unlock missing, second start, stop twice, restore control (0.453459ms)
✔ wrap-up covers completed failed cancelled; collect-end retry skips finished work (0.252ms)
✔ restart restores persisted nextDueAt; dual trigger at 30:00 runs once (0.474875ms)
✔ display idle 599 stays on, 600 may off on AC and DC; rollback restores backup only (0.203875ms)
✔ H04 设备台真实调用链：观测领取后启动；观测失败立即撤画面停控 (13.770792ms)
✔ H04 区分物理面板灭、锁屏与主动停控：黑屏不收回，主动停控才失效 (1.751209ms)
✔ H04 授权系统观测组合成 G07 闸门：双端新帧、黑屏、未锁、公开页才放行 (2.664125ms)
✔ H04 缺可信双端、双 scrcpy、伪造帧、锁屏和非公开前台全部 fail closed (0.654042ms)
✔ H04 持久补采：重启恢复、29:59 等待、30:00 仅 084 跑一次、 Lenovo 不执行 (1.142292ms)
✔ H04 安全收尾先撤画面再 Home，回读桌面且不传桌面；失败不假成功 (0.415292ms)
✔ H04 收尾请求由真实 G07 观察派生，失效即撤画面停控 (0.127834ms)
✔ H04 生产调用链覆盖观察、调度、收尾，不再只有 setter 定义 (3.984959ms)
✔ H04 Rust 设备后端使用官方黑屏/只看参数，收尾先停本任务投映再 Home 并回读 (4.147375ms)
✔ H04 F04 竞品链显式区分主动停控、锁屏和物理黑屏，仍保留 05→03→01/04 交接 (3.029375ms)
✔ H04 显示器脚本仍只改 VIDEOIDLE，不睡眠、不鼠标抖动、不阻止息屏 (0.474375ms)
✔ H04 调度调用链：补采台账经 bindOpsSchedule 校验、持久化、拒绝畸形输入 (5.037ms)
✔ F04 调用路径：设备台接入 05 华为 Mate50 RS 领取/收回，不绕过锁屏与息屏 (0.55225ms)
✔ F04 调用路径：移动样本包接入现有竞品界面，03 复核后才供 01/04 选题 (0.133208ms)
✔ F04 设备台：扫描后仅 Mate50 RS 显示 05 入口，领取/收回走后端独占链且保留设备行 (8.409125ms)
✔ F04 设备台：非 ready 的 Mate50 RS 只显示停用入口，点击不发起领取 (1.966334ms)
✔ F04 端到端：样本包导入、本机恢复、03复核和 01/04 选题交接 (11.837459ms)
✔ F04 本机恢复 schema： competitor 样本/复核可回读，缺值留空且远程证据与篡改被拒 (1.125458ms)
✔ F04 竞品面板：03 复核后显示 01/04 交接，缺值不以零补齐，HTML 全转义 (3.411792ms)
✔ F04 竞品面板：只读身份和无复核样本不得显示交接入口 (0.153792ms)
✔ F04 设备链：05 只能领取华为 Mate50 RS；争用、用户收回、息屏和锁屏均停控停传 (0.748917ms)
✔ F04 帧链：公开页当前帧允许只读采集；旧帧、断线、隐私页和写操作拒绝且不重放 (0.211292ms)
✔ F04 正向样本包：四平台字段、时间出处、本地证据和缺值留空均可验证 (2.498334ms)
✔ F04 会话证明闭环：领取必须先于启动，direct-usb 不得混入 relay 通道，终止原因与设备状态一致 (0.715708ms)
✔ F04 正向终止：用户收回或息屏前取得的本段证据可导入，终止后不得补写 (0.510875ms)
✔ F04 反向样本包：无会话证据、旧帧、隐私页、断线后事件、越权动作和错店全部拒绝 (5.459041ms)
✔ F04 同店复核：仅 03 通过后可交 01/04；错席、错店、早于采集或缺同店证据不得交接 (8.386917ms)
✔ F04 导入准入：重放去重、同证据冲突隔离，缺值保持空而不是零 (0.569ms)
✔ D02 调用路径：prism_ops_report → status_json → consumeOpsReportStatus (1.106458ms)
✔ D02 正例：报表消费方读到四分字段并识别 7/10 三项 (0.332833ms)
✔ D02 反例：缺报不填零，已交不重复回传 (0.119917ms)
✔ D01 源码声明六实体十路、S5/S6 串行且生产按钮关闭 (2.921542ms)
✔ D01 十路齐全且现行来源不报警 (32.434375ms)
✔ D01 十路漏一必须显式报警 (3.003292ms)
✔ D01 旧九路调度来源不得冒充现行十路 (2.577625ms)
✔ D01 状态未回 S6 时按九路漏一报警 (6.036541ms)
✔ D01 生产启用动作被拒绝 (2.257125ms)
✔ 02 六店巡检入口接线且动作受限 (2.646208ms)
✔ 02 六店巡检不走自动批准或本地动作链 (1.395375ms)
✔ 02 六店巡检关闭不删除审计状态 (1.723833ms)
✔ 02 六店巡检状态显式列出两轮覆盖风险 (0.693334ms)
✔ 02 六店巡检重新启用时能发现既有巡检传输 (0.324ms)
✔ 02 六店巡检严重负面会绑定源任务并入主聊即时队列 (0.28ms)
✔ 02 六店巡检状态持续暴露排队和派发延误 (0.407584ms)
✔ 02 六店巡检过期任务显式登记且晚报本地按时生成 (0.314708ms)
✔ 02 六店巡检负面按同卡更新与解除事件派发 (0.319791ms)
✔ 02 六店巡检待审批不占传输且共用登录显式等待 (2.095416ms)
✔ 02 六店接管状态机持久化代次与在途核销 (4.482792ms)
✔ 后端注册 sync_prism_ops_status,使用独立自建同步 profile 且保持 expectedRevision/channel CAS (2.691667ms)
✔ ops_report 只读投影暴露真实观测时间,前端巡检调用者摄入并同步脱敏事实 (1.0995ms)
✔ 生产调用者:只读投影乱序重复归一,经注册命令 CAS 同步且不传控制/敏感字段 (6.332792ms)
✔ 生产调用者:断线重放和 ack 丢失均不双写,重读结果按 generation/at 投影 (19.672459ms)
✔ 生产调用者:缺平台或缺真实观测时间的投影行不伪造事实,空板也不上传 (4.443ms)
✔ sync_prism_ops_status 从生产 caller 到打包权限完整贯通且不扩权 (4.031167ms)
✔ 离线授权契约:manager 可调用,非 manager/缺 permission/未知命令均拒绝 (0.65425ms)
ℹ tests 70
ℹ suites 0
ℹ pass 70
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 341.808459

```
