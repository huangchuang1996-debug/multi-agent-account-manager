# H03 离线验证证据

基线：`bd2b19029dccff73a46590c5bfcaf3924b354e80`（`refs/prism-audit/1222/F03`，远端 `prism1221/F03` 已核一致）。

生产提交：`9b9ef7faa6fe854f240ef4a5372e87fde9731093`。

本目录记录的是用 Git 精确对象/blobs 运行的离线 Node 测试，不是工作树副本、完整构建、Rust/TypeScript 编译、浏览器或真实设备验收。esbuild 仅在内存中 bundle/data URL 导入；未安装依赖，未 checkout，未启动采集，未接触商家或网络配置。

## 结果摘要

- RED（最终 H03 测试 × 未修 F03 基线）：9 项中 1 过 8 失败；复现缺探针默认放行、第二轮 blocked 早启、legacy `availableGib` 未接线、持续 blocked 漏报及 `NEEDS_RECHECK` 误归增量。见 `red-final.log`。
- H03 靶向最终对象：9/9 通过。见 `h03-targeted-green.log`。
- 既有 H49 调度回归：14/14 通过。见 `scheduler-regression.log`。
- 既有 D03 队列回归：5/5 通过。见 `queues-d03-regression.log`。
- 宿主恢复/磁盘门选择性回归（排除 CLI 文件路径用例）：8/8 通过。见 `host-selected-regression.log`。
- F03 容量回归：7/7 通过。见 `f03-capacity-regression.log`。

## 精确对象

- `src/prism-ops-collect-queues.ts` blob `d059ff387250f656313a3728b84b83b69c28e3e7`
- `src/prism-h49-collect-scheduler.ts` blob `19e026c7b37d344dadbe33380b73ddb68a12fff0`
- `scripts/h49-collect-host.mjs` blob `51b5983264274e629ecf3acb6eadaf295e9b0710`
- `tests/prism-h03-collect-scheduler.test.mjs` blob `1735da5687977400199103f8fa797126af476337`
- `tests/prism-h49-collect-scheduler.test.mjs` blob `73bbed351ca54e8225b0d8b6b17d3c2b304a3188`
- `tests/prism-f03-capacity.test.mjs` blob `cc24470eeaaaf822950ab5755cfa53f78769e4c1`
- `tests/h49-collect-host.test.mjs` blob `e136463ee5b9341b1ffe2e9abe8aa1d0793ab0f8`

`src/prism-h49-collect-controller.ts` 未修改；1536MiB、3072MiB、300 秒上限沿用 F03 现有实现，只做回归核验。
