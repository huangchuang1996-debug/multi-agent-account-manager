# PRISM1221-E01 测试证据

- 分支：`prism1221/E01`
- 基线：`prism1221/base` / `57724e85e7c7d9348a263fc75417d3055e38b9c7`
- 约束：未编译、未安装、未启动 ADB/镜像、未 checkout、未写共享 index
- 说明：测试证据不能冒充实机验收

## 命令

```
node --experimental-strip-types --test tests/prism-mobile-collect-e01.test.mjs
```

Node：`v26.7.0`

## 结果

```
✔ E01 双人争用仅一人得权
✔ E01 超时后领取失效
✔ E01 拔线、锁屏、设备更换均失效
✔ E01 收回后他人可领，非持有人不能代收
✔ E01 锁屏或拔线时拒绝新领取
✔ E01 Rust 领取收回入口存在
ℹ tests 6
ℹ pass 6
ℹ fail 0
```

退出码：0

## 未跑项

- `prism_devices.rs` 新增租约函数未执行 `rustc`/`cargo test`。
- 既有 `tests/prism-mobile-collect.test.mjs` 依赖完整源码树与 esbuild，未在本机工程 checkout 上跑。
- 未连接真实手机。

## 复现

只读拉取 `prism1221/E01` 后，在临时目录放入：

- `src/prism-mobile-collect.ts`
- `src-tauri/src/prism_devices.rs`
- `tests/prism-mobile-collect-e01.test.mjs`

执行上述 Node 命令。
