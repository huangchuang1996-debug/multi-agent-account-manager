# E04 QA05 测试证据

本文件只记录离线自测，不能冒充实机验收。未访问网络，未登录，未读凭据，未编译。真实服务器可用性保持未验证，不得宣称已部署。

- 代码提交：`3ef0c0bbdf53761496447cf191985bd3d8856024`
- 基线提交：`77e90d276aa3d3cd3786d3677ad13f545c3f7a37`
- 分支：`prism1221/E04`
- 复现：

```
node --experimental-strip-types --test tests/prism-cloud-vm-ready.test.mjs tests/prism-seven-cloud-deploy.test.mjs tests/prism-seven-cloud-adapter-negative.test.mjs
```

## 结果

- 36 通过，0 失败
- CLI 在操作员批准且管理配置齐全时接入 HTTPS 传输；dry-run 仍为默认
- mock fetch 覆盖成功路径、取消、重定向和坏状态
- 过期或错配出口、空进程号、不完整备份会在 apply 前拒绝；已安装制品摘要不符会失败
- live 输出标记 `serverAvailability=unverified` 且 `deploymentClaimed=false`
