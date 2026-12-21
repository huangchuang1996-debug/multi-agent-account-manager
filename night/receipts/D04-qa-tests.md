# PRISM1221-D04 QA 调用测试证据

- 分支：`prism1221/D04`
- 约束：未编译、未安装、未 checkout、未写共享 index、无实机动作
- 说明：测试证据不能冒充实机验收

## 调用路径

`evaluate_review_reply_batch → draft_review_with_platform_template；reconcile_legacy_review_reply / adaptTerminalStates → writeoff`

## 命令

```
node --experimental-strip-types --test tests/prism-review-writeoff-d04.test.mjs tests/prism-review-writeoff-d04-caller.test.mjs
```

## 结果

10 通过 / 0 失败

## 复现

只读拉取 `prism1221/D04` 后，将本分支改动文件放入临时目录，执行上述命令。
