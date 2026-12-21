# PRISM1221-D04 测试证据

- 分支：`prism1221/D04`
- 基线：`prism1221/base` / `57724e85e7c7d9348a263fc75417d3055e38b9c7`
- 约束：未编译、未安装、无真实提交、未 checkout、未写共享 index
- 说明：测试证据不能冒充实机验收

## 命令

```
node --experimental-strip-types --test tests/prism-review-writeoff-d04.test.mjs
```

Node：`v26.7.0`

## 结果

```
✔ D04 评价草稿优先平台模板
✔ D04 缺 ID 走独立分支
✔ D04 未知提交走独立分支
✔ D04 模板为空走独立分支
✔ D04 生日券、商品整改、未决评价按业务对象核销
✔ D04 无真实提交
✔ D04 Rust 核销入口存在且禁止真实提交
ℹ tests 7
ℹ pass 7
ℹ fail 0
```

退出码：0

## 未跑项

- `review_reply_policy.rs` 新增函数未执行 `rustc`/`cargo test`。
- 未向任何平台发送评价回复。

## 复现

只读拉取 `prism1221/D04` 后，在临时目录放入：

- `src/prism-review-writeoff.ts`
- `src-tauri/src/review_reply_policy.rs`
- `tests/prism-review-writeoff-d04.test.mjs`

执行上述 Node 命令。
