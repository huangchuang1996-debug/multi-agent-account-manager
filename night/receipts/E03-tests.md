# PRISM1221-E03 测试证据

- 分支：`prism1221/E03`
- 基线：`prism1221/base` / `57724e85e7c7d9348a263fc75417d3055e38b9c7`
- 约束：仅模拟已授权窗口的取消及交还、未绕过审批、未 checkout、未写共享 index
- 说明：测试证据不能冒充实机验收

## 命令

```
node --experimental-strip-types --test tests/prism-chromium-dialog-e03.test.mjs
```

Node：`v26.7.0`

## 结果

```
✔ E03 区分五类对话框
✔ E03 仅确定的取消进入候选，已授权窗口只模拟取消及交还
✔ E03 无最新画面、已被人接管、未知类别都停
✔ E03 未知、敏感、身份验证、扩权必须停，不绕过审批
✔ E03 升级、授权、整改不进入取消候选
✔ E03 取消按钮不确定则停
ℹ tests 6
ℹ pass 6
ℹ fail 0
```

退出码：0

## 未跑项

- 未打开真实 Chromium 窗口，未点击真实对话框。

## 复现

只读拉取 `prism1221/E03` 后，在临时目录放入 `src/prism-chromium-dialog.ts` 与 `tests/prism-chromium-dialog-e03.test.mjs`，执行上述 Node 命令。
