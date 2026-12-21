# E04 QA03 测试证据

本文件只记录离线自测，不能冒充实机验收。未登录、未改网络、未读凭据、未编译、未连接真实七云。

- 代码提交：`2e4866b5772ea50afe4275a0357bf470a7341157`
- 基线提交：`b09043fde302ff9952b3e8b32cad00b7c74d8744`
- 分支：`prism1221/E04`
- 复现：

```
node --experimental-strip-types --test tests/prism-cloud-vm-ready.test.mjs tests/prism-seven-cloud-deploy.test.mjs tests/prism-seven-cloud-adapter-negative.test.mjs
```

## 结果

- 28 通过，0 失败
- 种子 JSON 不能通过 `--live`
- `--simulate` 仅标记 `simulation-only`
- 坏制品证据、观察出口直连、部分安装失败均回滚
- live 在真实管理接口未知时失败关闭

## 缺失依赖

见 `deploy/seven-cloud/MISSING-MANAGEMENT-INTERFACE.md`。
