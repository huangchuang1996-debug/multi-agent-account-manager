# PRISM1221-D03 QA 调用测试证据

- 分支：`prism1221/D03`
- 约束：未编译、未安装、未 checkout、未写共享 index、无实机动作
- 说明：测试证据不能冒充实机验收

## 调用路径

`wireCollectScheduler → H49CollectScheduler.ingest → IsolatedCollectQueues.enqueue → tick → queues.tick`

## 命令

```
node --experimental-strip-types --test tests/prism-ops-collect-queues-d03.test.mjs tests/prism-ops-collect-queues-d03-caller.test.mjs
```

## 结果

8 通过 / 0 失败

## 复现

只读拉取 `prism1221/D03` 后，将本分支改动文件放入临时目录，执行上述命令。
