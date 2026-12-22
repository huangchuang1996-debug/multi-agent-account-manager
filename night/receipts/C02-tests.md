# PRISM1221-C02 测试证据

- 分支：`prism1221/C02`
- 基线：`prism1221/base` / `57724e85e7c7d9348a263fc75417d3055e38b9c7`
- 生产提交：`e836d57d96d7d5c3bc15c99693090a815a328f1f`、`5f0cf7167b5f8d7e4ce0fa8fa9fa045038a41efd`
- 测试提交：`58dfad4c5b2e6acfa9c2c30bad1c12f1130dc4e1`
- 约束：未编译、未安装、未 checkout、未写共享 index、未复制源码树、未访问真实设备或生产网络
- 说明：以下为离线测试证据，不冒充实机验收

## 执行方式

全部测试输入均通过 `git show 58dfad4c5b2e6acfa9c2c30bad1c12f1130dc4e1:<path>` 从私有分支 Git 对象读入内存；Node 用 `--input-type=module --eval` 直接执行测试模块。`tests/prism-project-sync.test.mjs` 的 esbuild `onLoad` 钩子以环境变量中的内存版 `src/prism-project-sync.ts` 替换同名文件，未写入临时源码副本；未改动的依赖只按现有只读源码树解析。云事件测试同样用环境变量注入内存版 Rust 源码做接线断言。

Node：`v26.7.0`

## 离线 Node 测试输出

```text
===== tests/prism-project-sync.test.mjs exit=0 =====
✔ 三方合并只合并独立改动，拒绝同项目分叉、跨项目抢占和缺失旧项目 (2.679792ms)
✔ 撤销优先：离线并发编辑不能恢复已归档项目，方向互换结果一致 (0.212083ms)
✔ 先读再写再核对，保留本机维护标记，缺失群和工单仅保留关联 (35.147042ms)
✔ 换人、中途本机改动、回读不一致及不同云端账号均不可覆盖 (1.049042ms)
✔ 断线自动重试：恢复后补齐同步，持久失败有上限，不越过边界 (314.364084ms)
✔ 存量重复与缺省字段先归一再比对，合并幂等且不重复携带工单 (0.967708ms)
✔ 归档项目的休眠依赖仅留本机不上线，账号通道变更持续拒绝 (0.924042ms)
✔ 端到端契约：回执丢失的断线重传不重复写，恢复后收敛 (126.758583ms)
✔ 端到端契约：另一终端抢先合入时 CAS 拒绝并重试收敛，全板无重复工单 (154.866416ms)
✔ 端到端契约：同单两端离线领取时仅保留云端先写一代 (151.135667ms)
✔ 端到端契约：云端版本回退持续拒绝，超页规模板单次全量合并不漏项 (107.511375ms)
ℹ tests 11
ℹ suites 0
ℹ pass 11
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 901.334041
===== tests/prism-c02-cloud-events.test.mjs exit=0 =====
✔ C02 云事件接线：按服务端序号去重排序，已游标覆盖的旧代次不得重放 (0.588542ms)
✔ C02 云取消接线：同批撤销先于派发生效，旧代次被拒，新代次可重试 (0.32125ms)
✔ C02 服务端接线：离线拉取保留远程任务撤回，其他远程控制事件仍默认拒绝 (0.091292ms)
ℹ tests 3
ℹ suites 0
ℹ pass 3
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 4.048583
overall_exit=0
```

## Rust 语法解析证据（非编译）

按原约束不能构建或运行 `cargo test`；仅用 `rustfmt --edition 2021 --emit stdout` 对改动 Rust 文件做解析检查，输出重定向丢弃，不写回文件：

```text
src-tauri/src/session_manager/cloud_sync.rs rustfmt_parse_exit=0
src-tauri/src/session_manager/project_sync.rs rustfmt_parse_exit=0
src-tauri/src/session_manager/project_sync_tests.rs rustfmt_parse_exit=0
src-tauri/src/session_manager/team_sync_tests.rs rustfmt_parse_exit=0
sync-server/src/lib.rs rustfmt_parse_exit=0
overall_exit=0
```

## 未跑项

- `src-tauri/src/session_manager/project_sync_tests.rs` 与 `src-tauri/src/session_manager/team_sync_tests.rs` 已追加正反用例，但因明确禁止构建，未执行 `rustc`/`cargo test`。
- `project_sync_tests.rs` 中需要 `PRISM_TEST_SYNC_BIN` 的真实本地服务测试保持 `#[ignore]`，未访问任何真实设备或生产网络。
- 真实账号、七云执行端和实机撤销验收仍待用户协同窗口。

## 可复现方法

在只读取得 `prism1221/C02` 的 `58dfad4c5b2e6acfa9c2c30bad1c12f1130dc4e1` 后，不 checkout 工程：

1. 用 `git show 58dfad4c5b2e6acfa9c2c30bad1c12f1130dc4e1:tests/prism-project-sync.test.mjs` 读取测试模块，用 `git show 58dfad4c5b2e6acfa9c2c30bad1c12f1130dc4e1:src/prism-project-sync.ts` 生成 `PRISM_PROJECT_SYNC_SOURCE_B64`，再执行 `node --input-type=module --eval <测试模块>`。
2. 用同样方法读取 `tests/prism-c02-cloud-events.test.mjs`，并分别把 `src-tauri/src/session_manager/cloud_sync.rs`、`sync-server/src/lib.rs`、`src-tauri/src/session_manager/team_sync_tests.rs` 以 base64 放入 `PRISM_C02_CLOUD_RS_B64`、`PRISM_C02_SERVER_RS_B64`、`PRISM_C02_TEAM_TESTS_B64` 后执行。
3. 集成环境允许本地开发副本时，可直接运行 `node --test tests/prism-project-sync.test.mjs tests/prism-c02-cloud-events.test.mjs`；Rust 测试需在解除“禁止构建”限制后另行执行。
