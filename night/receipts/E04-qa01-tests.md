# E04 QA01 测试证据

本文件只记录离线自测，不能冒充实机验收。未登录、未改网络、未读凭据、未编译、未对七云做 live apply。

- 代码提交：`2035f29aa4bf4be61939796f8c9158511e545083`
- 基线提交：`3ae49dfc3b8ee79a75b970d3944192ae8962ebc1`
- 分支：`prism1221/E04`
- Node：`v26.7.0`
- 复现：

```
node --experimental-strip-types --test tests/prism-cloud-vm-ready.test.mjs tests/prism-seven-cloud-deploy.test.mjs tests/prism-seven-cloud-adapter-negative.test.mjs
node --experimental-strip-types scripts/prism-seven-cloud-deploy.mjs --action deploy
node --experimental-strip-types scripts/prism-seven-cloud-deploy.mjs --live --action deploy
node --experimental-strip-types scripts/prism-seven-cloud-deploy.mjs --config deploy/seven-cloud/config.placeholder.json --action precheck
node --experimental-strip-types scripts/prism-seven-cloud-deploy.mjs --offline --apply --operator-approved --action deploy
```

## 结果

- 21 通过，0 失败
- 默认 dry-run 成功
- `--live --action deploy` 不再退出 2，保持 dry-run
- 占位配置 precheck 失败
- `--offline --apply --operator-approved` 可对离线七云分批部署并做版本/应用出口探针

## 未覆盖

- 未注入真实管理通道执行器，未对七云实机探针
- 真实账号验收仍待用户协同
