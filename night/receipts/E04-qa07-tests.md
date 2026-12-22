# E04 QA07 测试证据

本文件只记录离线自测，不能冒充实机验收。未访问网络，未登录，未读凭据，未编译。真实服务器可用性保持未验证，不得宣称已部署。

- 代码提交：`40b9b5eb6b76778a1d8e1664b14a0aa39da14f5b`
- 基线提交：`53b4de0b6856ac35bbb45b9fbff97787cab8d8c0`
- 分支：`prism1221/E04`
- 复现：

```
node --experimental-strip-types --test tests/prism-cloud-vm-ready.test.mjs tests/prism-seven-cloud-deploy.test.mjs tests/prism-seven-cloud-adapter-negative.test.mjs
```

## 结果

- 44 通过，0 失败
- 版本探针保留 `processRunning`；版本停机但出口报运行会被拒绝
- 部署与健康要求两路探针一致且进程运行；停机回滚要求两路都报告停机
- live 探针按当前观察时钟判断；延迟后的新鲜证据可通过，过期证据拒绝
