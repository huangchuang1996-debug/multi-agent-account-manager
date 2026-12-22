# PRISM1221-D01 测试证据

- 分支：`prism1221/D01`
- 基线：`prism1221/base` / `57724e85e7c7d9348a263fc75417d3055e38b9c7`
- 约束：未编译、未安装、未 checkout、未写共享 index、未启用生产按钮、未接真实设备或生产网络
- 说明：测试证据不能冒充实机验收

## 命令

在仅含本任务文件的临时目录执行（源文件来自 Git 对象，不是本机开发副本）：

```
node --experimental-strip-types --test tests/prism-ops-schedule-d01.test.mjs
```

Node：`v26.7.0`

## 结果

```
✔ D01 源码声明六实体十路、S5/S6 串行且生产按钮关闭
✔ D01 十路齐全且现行来源不报警
✔ D01 十路漏一必须显式报警
✔ D01 旧九路调度来源不得冒充现行十路
✔ D01 状态未回 S6 时按九路漏一报警
✔ D01 生产启用动作被拒绝
ℹ tests 6
ℹ pass 6
ℹ fail 0
```

退出码：0

## 未跑项

- `src-tauri/tests/ops_schedule_isolated.rs` 已追加同口径正反用例，但本任务禁止编译，未执行 `rustc`/`cargo test`。
- 既有 `tests/prism-ops-schedule-ui.test.mjs` 依赖完整源码树读盘，未在本机工程 checkout 上跑。

## 复现

只读拉取 `prism1221/D01` 对象后，把下列文件放入临时目录并执行上述 Node 命令：

- `src/prism-ops-schedule.ts`
- `src-tauri/src/session_manager/ops_schedule.rs`
- `tests/prism-ops-schedule-d01.test.mjs`
