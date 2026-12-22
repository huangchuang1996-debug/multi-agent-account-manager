# E04 QA02 测试证据

本文件只记录离线自测，不能冒充实机验收。未登录、未改网络、未读凭据、未编译、未对真实七云做 live 操作。管理通道使用临时目录中的已批准文件通道。

- 代码提交：`2ccd02d2852558bcdaf626172f82cb739c663cbf`
- 基线提交：`f23a0fb30417ab6f20bd3e689d85d2b8a67a9a76`
- 分支：`prism1221/E04`
- Node：`v26.7.0`
- 复现：

```
node --experimental-strip-types --test tests/prism-cloud-vm-ready.test.mjs tests/prism-seven-cloud-deploy.test.mjs tests/prism-seven-cloud-adapter-negative.test.mjs
```

## 结果

- 26 通过，0 失败
- 已批准 live 传输接入管理通道后可探针
- 部分 apply 先写入再抛错会回滚该主机
- CLI 部署先落盘备份，健康检查拒绝不匹配并标记 offline-synthetic，回滚读取备份清单

## 未覆盖

- 未连接真实七云管理网络
- 真实账号验收仍待用户协同
