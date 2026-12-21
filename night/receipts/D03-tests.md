# PRISM1221-D03 测试证据

- 分支：`prism1221/D03`
- 基线：`prism1221/base` / `57724e85e7c7d9348a263fc75417d3055e38b9c7`
- 约束：未编译、未安装、未真跑采集、未 checkout、未写共享 index
- 说明：测试证据不能冒充实机验收

## 命令

```
node --experimental-strip-types --test tests/prism-ops-collect-queues-d03.test.mjs
```

Node：`v26.7.0`

## 结果

```
✔ D03 超时补采队列与十分钟增量队列隔离
✔ D03 单路 6300 秒超时不拖住其他店
✔ D03 断点可续
✔ D03 资源不足有原因且不真跑采集
✔ D03 内存恢复后可继续排队，仍不采集
ℹ tests 5
ℹ pass 5
ℹ fail 0
```

退出码：0

## 未跑项

- 未启动真实采集、浏览器或五店机。
- 40GiB 预留仅作离线内存门，未探测本机真实内存。

## 复现

只读拉取 `prism1221/D03` 后，在临时目录放入 `src/prism-ops-collect-queues.ts` 与 `tests/prism-ops-collect-queues-d03.test.mjs`，执行上述 Node 命令。
