# E04 测试证据

本文件只记录离线自测，不能冒充实机验收。未编译 Tauri/Rust，未安装依赖，未访问真实网络或凭据。

- 代码提交：`654b0d521d07743fce1273291ff05604816061b7`
- 分支：`prism1221/E04`
- Node：`v26.7.0`
- 复现（在仅含本提交源文件的临时目录执行，不要 checkout 本机工程）：

```
node --experimental-strip-types --test tests/prism-cloud-vm-ready.test.mjs tests/prism-seven-cloud-deploy.test.mjs
node --experimental-strip-types scripts/prism-seven-cloud-deploy.mjs --action precheck
node --experimental-strip-types scripts/prism-seven-cloud-deploy.mjs --action deploy
node --experimental-strip-types scripts/prism-seven-cloud-deploy.mjs --live
```

## 结果

- `tests/prism-cloud-vm-ready.test.mjs` 与 `tests/prism-seven-cloud-deploy.test.mjs`：13 通过，0 失败
- 部署 CLI 默认 dry-run，主机版本保持 `pkg-e04-0`
- `--live` 退出码 2，拒绝真实网络

## 原始输出

```
cwd: /tmp/prism1221-e04-FX2Mrz/testrun
node: v26.7.0
command: node --experimental-strip-types --test tests/prism-cloud-vm-ready.test.mjs tests/prism-seven-cloud-deploy.test.mjs

✔ 五门全部通过才判定云机就绪
✔ 资源不足、桌面未绘、授权缺失、异店读取、交接未完成分别阻断
✔ 成员 VM 拼入桌面协议不得判定桌面就绪
✔ 重放排队超过 37 分钟且仍在线时允许重放，不按时钟断开
✔ 在线超过四小时仍保持会话，不按时钟强制断开
✔ 仅因时钟请求强制断开必须拒绝
✔ 授权撤销或同店身份冲突才允许断开，离线只等待重连
✔ 七云清单固定为 01/02/03/04/05/10/11，占位配置可通过预检
✔ 境外走 Vultr，境内走五店机，管理通道独立
✔ 出口异常不得静默直连，凭据或真实地址配置必须拒绝
✔ 部署默认 dry-run，离线 apply 幂等，分批健康检查后可回滚
✔ 验证表覆盖逐机出口、五桌面、重启恢复与同步
✔ 命令行默认 dry-run，拒绝 --live
ℹ tests 13
ℹ pass 13
ℹ fail 0

cli live:
拒绝真实网络操作：本脚本只允许离线 dry-run 或 --offline 内存演练。
live_exit:2
```

## 未覆盖

- 未跑 `tsc` / `cargo test`（任务禁止编译）
- 未做七云实机部署、重启或跨端同步
- 真实账号验收仍待 12 月 22 日上午用户协同
