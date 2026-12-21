# E04 QA04 测试证据

本文件只记录离线自测，不能冒充实机验收。未访问网络，未登录，未读凭据，未编译，真实服务器可用性保持阻断。

- 代码提交：`374d6390ef6d0abcdd61ffb401da6fb7e840b583`
- 基线提交：`3a33fd8ea10c6b0239a02b889e828462ea6ce46b`
- 分支：`prism1221/E04`
- 复现：

```
node --experimental-strip-types --test tests/prism-cloud-vm-ready.test.mjs tests/prism-seven-cloud-deploy.test.mjs tests/prism-seven-cloud-adapter-negative.test.mjs
```

## 结果

- 33 通过，0 失败
- 注入离线传输后，`prism-mgmt-v1` 客户端可校验身份、版本、制品摘要和独立出口证据
- 畸形响应、超时、缺证据、摘要不匹配会失败；可回滚的路径已复核
- 合法配置下 CLI live 仍返回“真实服务器可用性已显式阻断”
