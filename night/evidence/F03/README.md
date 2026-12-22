# PRISM1221-F03 离线测试证据

本目录只保存离线夹具与静态解析证据；**不是实机验收**，未访问真实浏览器、商家后台、生产网络、凭据或设备。

## 最终套件汇总

| 套件 | 结果 |
|---|---:|
| `tests/prism-f03-capacity.test.mjs` | 7/7 通过 |
| `tests/prism-ops-anomaly-grid-f03.test.mjs` | 4/4 通过 |
| `tests/prism-f03-runtime-wiring.test.mjs` | 6/6 通过 |
| `tests/h49-collect-host.test.mjs` | 35/35 通过 |
| `tests/prism-h49-collect-controller.test.mjs` + `tests/prism-h49-collect-scheduler.test.mjs` | 59/59 通过 |
| `tests/prism-cloud-runner.test.mjs` + `tests/prism-cloud-vm-ready.test.mjs` | 21/21 通过 |
| `tests/prism-ops-collect-queues-d03.test.mjs` + `tests/prism-ops-collect-queues-d03-caller.test.mjs` | 8/8 通过 |
| `tests/prism-ops-schedule-d01.test.mjs` | 6/6 通过 |
| 合计 | 146/146 通过 |

## 关键证据文件

- `verification-summary.txt`：最终一遍完整汇总。
- `suite-*.log` / `f03-*.log` / `h49-host.log`：各套件原始 node test 输出。
- `dependency-bundle.log`：宿主依赖闭包与面板/30格模块 esbuild 离线打包烟测。
- `dependency-baseline.log`：79 个非目标 `src/*.ts` 依赖与 integration 基线逐字节一致；只有 5 个目标 src 文件为改动或新增。
- `object-equality.txt`：提交对象与会话内已验证文件逐字节一致。
- `syntax-parse.log`：3 个 `.mjs` `node --check` 与 2 个 Rust 文件 rustfmt parse-only，均 rc=0。
- `red-*.log`：实现前/修正前的反向失败证据，证明测试不是事后恒绿。

## 复现命令（离线）

```sh
node --experimental-strip-types --test tests/prism-f03-capacity.test.mjs
node --experimental-strip-types --test tests/prism-ops-anomaly-grid-f03.test.mjs
node --experimental-strip-types --test tests/prism-f03-runtime-wiring.test.mjs
node --experimental-strip-types --test tests/h49-collect-host.test.mjs
node --experimental-strip-types --test tests/prism-h49-collect-controller.test.mjs tests/prism-h49-collect-scheduler.test.mjs
node --experimental-strip-types --test tests/prism-cloud-runner.test.mjs tests/prism-cloud-vm-ready.test.mjs
node --experimental-strip-types --test tests/prism-ops-collect-queues-d03.test.mjs tests/prism-ops-collect-queues-d03-caller.test.mjs
node --experimental-strip-types --test tests/prism-ops-schedule-d01.test.mjs
```

限制：遵守派单约束，未运行 `cargo check`、编译、打包或生产定时器；Rust 证据仅限 rustfmt parse-only 与源码接线测试。
