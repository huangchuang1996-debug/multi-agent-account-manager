# PRISM1221-F04 离线验证证据

本目录只保留可复核证据，不含调试大日志、备份替身或真实设备/账号材料。所有证据均为离线夹具与 Git 对象覆盖验证，**不是实机验收**。

- 测试提交：`1b46a0ac47f8ea5b748e7a58ba6557c724c19f7c`
- 生产实现提交：`e83f3210ca35a7e66b79e3fbd115bbbf756e9a2c`
- 运行环境：node v26.7.0，esbuild 0.25.12；未安装依赖、未编译、未构建、未 checkout。

## 文件索引

| 文件 | 含义 |
|---|---|
| `red-initial-missing-module.log` | 初始验收在基线/缺实现时无法解析 `prism-mobile-competitor` 的红灯证据 |
| `red-operator-targeted.log` | 05 自主 operator/direct-USB 约束补测先红的证据 |
| `red-frame-strict.log` / `green-frame-strict.log` | 帧版本重复/旧帧 strict advance 的红绿证据 |
| `red-session-closure.log` / `green-session-closure.log` | 领取早于启动、relay 通道、终止原因一致性补洞的红绿证据 |
| `final-node-test.log` | 最终四套 committed node 验收：15/15 通过、0 失败 |
| `integration-flow.log` | 只读 Git 对象覆盖下的端到端链路：解析→确认→本机保存/回读→03复核→渲染 01/04 交接，rc=0 |
| `syntax-check.log` | 5 个 committed `.mjs` 测试文件 `node --check` 全部 rc=0 |
| `bundle-check.log` | 核心、面板、设备台、恢复层 esbuild 离线打包全部 rc=0 |
| `boundary-whitespace.txt` | 补丁边界、helper 与基线逐字节一致、whitespace_error_count=0 |
| `shared-file-diffs.txt` | 4 个共用文件的最小接线 diff |
| `diff-check.log` | `git diff --check` rc=0 与提交 diff stat |
| `object-equality.txt` | 本地候选文件与实现提交内 blob 全部一致 |
| `g02-overlap.diff` | 当前 G02 `35d5cdc...` 对共用文件的只读重叠证据；未合并 |
| `integration-overlap-scan.txt` | F/G 分支共用文件重叠扫描与语义边界 |
| `verification-summary.txt` | 验收命令、结果和限制汇总 |
