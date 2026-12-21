# PRISM1221-E02 测试证据

- 分支：`prism1221/E02`
- 基线：`prism1221/base` / `57724e85e7c7d9348a263fc75417d3055e38b9c7`
- 约束：仅测试数据、未读屏、未传隐私页、未 checkout、未写共享 index
- 说明：测试证据不能冒充实机验收

## 命令

```
node --experimental-strip-types --test tests/prism-mobile-frame-e02.test.mjs
```

Node：`v26.7.0`

## 结果

```
✔ E02 当前公开帧点击并核对返回变化
✔ E02 旧帧点击被拒
✔ E02 断线不重放
✔ E02 隐私页面停传
✔ E02 返回无变化不得当作成功
ℹ tests 5
ℹ pass 5
ℹ fail 0
```

退出码：0

## 未跑项

- 未采集真实画面，未点击真实设备。

## 复现

只读拉取 `prism1221/E02` 后，在临时目录放入 `src/prism-mobile-frame.ts` 与 `tests/prism-mobile-frame-e02.test.mjs`，执行上述 Node 命令。
