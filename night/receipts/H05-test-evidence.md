# PRISM1222-H05 离线测试证据

生成时间：2026-12-23 00:13 +0800。本文只记录本机离线验证；不代表真实设备、真实云端、真实账号或 packaged app 验收。

## 对象与约束

- H05 基线：`refs/prism-audit/1222/F05` / `prism1221/F05` = `5eedf2c952bc8e682d28f07c39f886e569f089f7`
- 合入 F06：`9b6cc2e1d2d412a36697de00269e0d1e9d9b8046`
- 合入 G06：`19ff99a501df63f8f66300cb0947bbbcddbd97f5`
- integration 共同基线：`960762fb1a909c3acc1384c2b4bdebc9242ea7d1`
- F02 当前版 `5c4693b9ee4f6727ac819d9dd2986d8a19309c2b`、G07 当前版 `4f22c198b65c5c74b1fdef861be0498d6dd86310` 只核背景，未并入 H05。
- 未 clone、未 checkout、未复制完整项目、未写共享 index、未安装依赖、未构建/打包、未登录、未访问云端/真实设备/真实账号/凭据/生产。测试目录只抽取目标文件和最小未变更依赖。
- 磁盘约束：测试前 `/` 与数据卷可用约 `62Gi`，高于 40GiB 下限。
- Git 装配：共享对象库只读引用；唯一临时 `GIT_INDEX_FILE` + `hash-object/update-index --cacheinfo/write-tree/commit-tree`；临时 index 用后删除。

## 合并对象证据

`git merge-tree --write-tree` 预检无冲突，随后用真实双父提交保留来源：

```text
F05+F06 tree=0436a950b9d8b88bcd75b11149e7ab93118c8b52
merge F06 commit=beee7a22fe94ec254bbacc97692402e8fbb8b1c2
(F05,F06) 双父

merge G06 tree=32436422d628f18dface780b57a6b623d03fa323
merge G06 commit=d4b31c8efc21b6654cccc6c2b857b63c0376c5d0
(merge-F06,G06) 双父

implementation tree=32b0077cd754e697780cdc043650a7d117b2728c
implementation commit=2c0869c33a947ded6a3fb4183c746cf2c7178c9a
```

祖先核验：

```text
F05 ancestor=yes
F06 ancestor=yes
G06 ancestor=yes
```

## H05 实现相对合并基线的真实文件面

```text
M  scripts/prism-cross-device-audit.mjs
M  src-tauri/src/session_manager/real_link_probe.rs
M  src/main.ts
M  src/prism-mobile-task-bridge.ts
M  src/prism-real-link-probe.ts
M  tests/prism-cross-device-audit.test.mjs
A  tests/prism-h05-integration-contract.test.mjs
A  tests/prism-h05-real-link-event-visibility.test.mjs
M  tests/prism-mobile-task-bridge.test.mjs
M  tests/prism-real-link-packaging-contract.test.mjs
M  tests/prism-real-link-probe.test.mjs
```

统计：`11 files changed, 738 insertions(+), 62 deletions(-)`。`git diff --check` 退出码 `0`。`scripts/prism-cross-device-audit.mjs` 在提交对象中保持 `100755`。

相对 F05 的总文件面还包含按双父合并带入的 F06/G06 文件：`night/receipts/F06.md`、`src-tauri/src/hive_lark.rs`、`src/prism-mobile-task-bridge.ts`、`tests/prism-mobile-task-bridge.test.mjs`、`scripts/prism-cross-device-audit.mjs`、`tests/prism-cross-device-audit.test.mjs`，以及 H05 对上述文件的修改；未并入 F02/G07。

## 提交对象与已测内容一致性

以下提交对象 blob 与本轮实际测试文件逐项一致，核验结果全 `OK`：

```text
scripts/prism-cross-device-audit.mjs                 1e8435de1f08567cfc7e4037e9bcb3719fb90bae
src-tauri/src/session_manager/real_link_probe.rs     78abe8705503413bee3a3cf0e1e54bbebae36a81
src/main.ts                                          42922676ec5338b1d8684cbf7eae19ed54538ff8
src/prism-mobile-task-bridge.ts                      c55bbcb45d05ec019165dfcecd9c05f36bf4d105
src/prism-real-link-probe.ts                         63cf8dbb6d74018df74b37a959a7da7c0cd0c57f
tests/prism-cross-device-audit.test.mjs              fde0d7e4cd336fbab698bab71614d8384ad5dd6d
tests/prism-h05-integration-contract.test.mjs        a25553f0fd4c8094dcf22c99723e3c581439c666
tests/prism-h05-real-link-event-visibility.test.mjs  ca1bed83d3ffc25ae8543ba35e7d3b7c44006d55
tests/prism-mobile-task-bridge.test.mjs              faf56edfed7aece636b599b71a51be8f4dc47f54
tests/prism-real-link-packaging-contract.test.mjs    05b920e1c3268d2ec50e5d5b03e427e3562a83af
tests/prism-real-link-probe.test.mjs                 06fc6ff1b81ae6c7cc8871d4aa8662eecfb88525
```

## TDD RED 证据

首轮目标红灯均来自缺失能力，不是事后补写：

```text
real-link H05：SyntaxError，尚无 realLinkEventVisibilitySummary 导出；tests 1 / pass 0 / fail 1
mobile H05：缺持有设备、缺同代次审批证据、暂停/恢复缺持有设备 3 项失败；tests 32 / pass 29 / fail 3
audit H05：倒序、时钟偏差边界、同代次第二交接缺释放、缺持有证据/重复回调 4 项失败；tests 20 / pass 16 / fail 4
pause/resume workEpoch 补充：实现前 1 项失败；tests 33 / pass 32 / fail 1
```

实现期出现过一次暂停/恢复测试红灯，原因是测试指令错误携带审批 route，被既有“暂停/恢复不得携带审批决策路由”校验拒绝；修正测试夹具后复测。这不是有效的产品 RED 证据，未作为缺陷修复依据。

## 最终 GREEN 证据

最后一次冻结后复跑，所有命令退出码均为 `0`：

| 套件 | tests/pass/fail |
| --- | ---: |
| `tests/prism-real-link-probe.test.mjs` | 4/4/0 |
| `tests/prism-h05-real-link-event-visibility.test.mjs` | 4/4/0 |
| `tests/prism-real-link-packaging-contract.test.mjs` | 3/3/0 |
| `tests/prism-approval-dirty-sync-contract.test.mjs` | 2/2/0 |
| `tests/prism-mobile-task-bridge.test.mjs` | 33/33/0 |
| `tests/prism-hive-task-events.test.mjs` | 15/15/0 |
| `tests/prism-desktop-commands.test.mjs` | 2/2/0 |
| `tests/prism-cross-device-audit.test.mjs` | 20/20/0 |
| `tests/prism-h05-integration-contract.test.mjs` | 1/1/0 |
| `sync-server-cf/tests/project-cas.test.mjs` | 1/1/0 |
| `sync-server-cf/tests/sync-hub.test.mjs` | 3/3/0 |
| `tests/prism-ops-status-backend-contract.test.mjs` | 2/2/0 |
| `tests/prism-ops-status-caller.test.mjs` | 3/3/0 |
| `tests/prism-ops-status-packaging-contract.test.mjs` | 2/2/0 |
| `tests/prism-ops-status-sync.test.mjs` | 17/17/0 |
| `tests/prism-project-sync.test.mjs` | 11/11/0 |
| **合计** | **123/123/0** |

语法/结构核验：

```text
node --check scripts/prism-cross-device-audit.mjs rc=0
node --check tests/prism-h05-real-link-event-visibility.test.mjs rc=0
node --check tests/prism-h05-integration-contract.test.mjs rc=0
esbuild transform src/prism-real-link-probe.ts rc=0
esbuild transform src/prism-mobile-task-bridge.ts rc=0
esbuild transform src/main.ts rc=0
rustfmt --edition 2021 --emit stdout src-tauri/src/session_manager/real_link_probe.rs rc=0
```

说明：esbuild 为单文件 TypeScript 语法转换，不解析依赖、不是 typecheck/构建。rustfmt 只解析并丢弃输出，不格式化落盘。`rustfmt --check` 对基线文件和补丁文件均因既有 2 空格缩进产生整文件格式 diff；本次未把无关整文件重排带入提交。

## 依赖补齐过程事实

- `prism-real-link-packaging-contract` 初次运行时第三项因 scratch 未含未变更基线文件 `src-tauri/src/session_manager/cloud_sync.rs` 报 `ENOENT`；补齐最小依赖后 3/3 通过。该红灯不是产品回归。
- `prism-desktop-commands` 初次运行时 `missingFile` 全量出现，原因是 scratch 未含 `src-tauri/permissions/autogenerated` 未变更权限夹具；按合并树只读导出后 2/2 通过。
- esbuild 首次 harness 放在 `/tmp/prism-h05-work` 根目录，模块解析找不到 scratch 内 symlink 的 `esbuild`；把临时 harness 放入测试树后 3 个目标文件 transform 均通过。两次均为测试环境补齐，不削弱静态契约。

## 覆盖到的 H05 场景映射

- 同一事件/代次三端落地：`realLinkEventVisibilitySummary` 4 项 H05 测试；最近同步时间只保留为 transport freshness，不再充当同单 10 秒证据。
- 并发持有：real-link CAS 领取单持有/冲突重读；移动桥并发 exactly-once；audit 同代次第二交接缺释放失败。
- 倒序/时钟偏差：Mac offline → Windows continue 倒序失败；间隔等于偏差上界不可证，严格超过才可证。
- 缺持有证据/旧主恢复：审批和暂停/恢复/撤销恢复缺 deviceId 或缺同 `workEpoch` 证据 fail-closed；旧端/旧代次不得重放。
- 重复回调/撤销终态/断线重放：重复事件与重复回调不计通过；撤销终态不可复活；离线结果不明不用空输入重放。
- Mac 离线 Windows 续作：必须同任务、同代次、同交接关联且顺序可证；飞书单列，不计入原生 iOS。

## 未执行与不可声称

- 未运行 `cargo check`、`cargo test`、TypeScript 全量 typecheck、前端/Tauri 构建或打包。
- 未启动 packaged app，未部署/访问 Cloudflare Worker、真实 self-hosted sync、真实飞书、Mac/Windows/iOS/Android 真机或生产账号。
- 所有测试都是离线 fake/in-memory、静态契约或本地 CF DO harness；audit exit 0 也只是离线证据格式复核，不是实机验收。
- endpoint 在离线层主要证明 schema/调用链能按端点记账；真实入口可验性仍需实机验收确认。
