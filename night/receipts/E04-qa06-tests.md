# E04 QA06 测试证据

本文件只记录离线自测，不能冒充实机验收。未访问网络，未登录，未读凭据，未编译。真实服务器可用性保持未验证，不得宣称已部署。

- 代码提交：`1922ccd9fa8938da74e06fc0c019d70bef067525`
- 基线提交：`2035b0b07d854eba0d1241e18f61f6b766b2fd0b`
- 分支：`prism1221/E04`
- 复现：

```
node --experimental-strip-types --test tests/prism-cloud-vm-ready.test.mjs tests/prism-seven-cloud-deploy.test.mjs tests/prism-seven-cloud-adapter-negative.test.mjs
```

## 结果

- 40 通过，0 失败
- live apply 缺少 `--backup-out`、混合 `--live/--offline`、合成批准和 `--now` 均被拒绝
- live apply 在每次变更前原子落盘并回读备份；进程中断后备份仍可回读
- 停机备份可精确恢复；live 回滚标签为 `management-channel-unverified`
