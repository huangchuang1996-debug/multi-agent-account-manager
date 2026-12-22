# PRISM1221-D02 测试证据

- 分支：`prism1221/D02`
- 基线：`prism1221/base` / `57724e85e7c7d9348a263fc75417d3055e38b9c7`
- 约束：未编译、未安装、未 checkout、未写共享 index、未接真实设备或生产网络
- 说明：测试证据不能冒充实机验收

## 命令

```
node --experimental-strip-types --test tests/prism-ops-report-d02.test.mjs
```

Node：`v26.7.0`

## 结果

```
✔ D02 业务日、采集时间、交易日、来源版本分列保存
✔ D02 历史 7/10 报表样本识别三项
✔ D02 缺报不填零
✔ D02 已交样本不重复回传
✔ D02 混用采集时间与业务日必须拒绝
✔ D02 真零保留，不得把未知改写成零
✔ D02 Rust 生产函数保留四分字段且缺报不填零
ℹ tests 7
ℹ pass 7
ℹ fail 0
```

退出码：0

## 未跑项

- `ops_report.rs` 内新增函数未执行 `rustc`/`cargo test`（任务禁止编译）。
- 历史 7/10 样本为离线夹具，不是实机报表。

## 复现

只读拉取 `prism1221/D02` 后，在临时目录放入：

- `src/prism-ops-report-d02.ts`
- `src-tauri/src/session_manager/ops_report.rs`
- `tests/prism-ops-report-d02.test.mjs`

执行上述 Node 命令。不要 checkout 本机工程。
