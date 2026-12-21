# PRISM1221-C03 离线测试证据

对应代码提交：`c33f7b366a829632bfb7ef1e4b80813d131cb5e9`。

本目录只记录本地离线证据。所有门店、平台、执行端、任务号、登录主体和快照均为虚构输入；没有访问真实设备、真实账号、商家后台、生产网络或凭据，也不能冒充实机验收。受任务约束未 checkout、未构建、未安装、未合并。

## 结果摘要

- `executor-authority-test.log`：9/9 通过。覆盖七云 01/02/03/04/05/10/11 与五店机识别、故障切换后唯一持有者、旧端复活/旧代次/过期租约/交还在途/在途未核销禁写、双持与共享登录/五店机互斥、快照重复行去重、snake_case/camelCase、舰队清单与 CLI。
- `h49-orchestrator-test.log`：18/18 通过。除既有 H49 回归外，覆盖 runner 前旧代次/旧端复活/租约过期阻断，审批后执行边界失权阻断，outbox 入队前失权不写，receipt 核销前失权不写，cloud-03/03 别名归一、身份冲突 fail-closed、平台属于执行权精确键。
- `cloud-runner-test.log`：14/14 通过。既有的 02 云电脑守卫回归之外，覆盖核权器缺失/端点身份不符/声明不完整不观察不动作，旧端复活、旧代次、过期租约、核权不可达在动作前拒绝，failover 中途失权后下一动作停止，`verified_output` 边界失权不产出可入账行，云05回切后按最新代次放行且声明精确绑定键。
- `cloud-ingest-test.log`：4/4 通过。云 runner 强制核权后，入口到入账、跨环境/错店隔离、重放不重复与环境冲突冻结回归仍通过。
- `morning-compat-test.log`：4/4 通过。晨报兼容与撤权冻结回归仍通过。
- `takeover-audit-fleet-test.log`：3/3 通过。正向为云05故障→云03接管→云05回切，反向覆盖旧端复活业务回执、旧代次证据、错误回切端、未知执行端、跨云共享登录备用重叠。
- `takeover-audit-regression-test.log`：28/28 通过，证明既有 02/windows 接管审计语义未回归。
- `release-precheck-test.log`：12/12 通过，证明原发布预检未回归，且 executor authority 快照可嵌入/注入发布预检，双持时 exit 1。
- `executor-authority-contract-test.log`：3/3 通过。静态锁定 ops_report 的 primary/standby 持久化映射、failover 去 windows/02 硬编码、H49 runner/outbox/receipt 三个写边界核权、cloud runner start/lease/action/verified_output 四类边界核权、cloud ingest 注入传递。
- `executor-precheck-pass.rc` = 0：cloud-03 别名归一为 03 后，当前持有者最新代次写入被授权。
- `executor-precheck-stale-owner.rc` = 1：旧端复活即使用当前代次也被 `executor_mismatch` 拒绝，旧代次被 `generation_stale` 拒绝。
- `script-syntax-summary.txt`：四个 `.mjs` 生产/预检脚本 `node --check` rc=0。
- `rustfmt-summary.txt`：`ops_schedule.rs`/`ops_report.rs` 仅以 rustfmt 做解析/格式检查，rc=0；这不是 build、typecheck 或编译证据。

## 复现方法

在包含本提交的普通本地树中可运行：

```sh
node --test tests/prism-executor-authority.test.mjs
node --test tests/prism-executor-authority-contract.test.mjs
node --test tests/prism-h49-orchestrator.test.mjs
node --test tests/prism-cloud-runner.test.mjs
node --test tests/prism-cloud-ingest.test.mjs
node --test tests/prism-morning-compat.test.mjs
node --test tests/prism-takeover-audit-fleet.test.mjs
node --test tests/prism-takeover-audit.test.mjs
node --test tests/prism-release-precheck.test.mjs
```

本次会话受“禁止 checkout/禁止复制工程”约束，测试从唯一临时 staging 文件运行；`object-equality.txt` 已逐文件证明 staging 字节与 Git 提交对象完全一致。H49、takeover audit、cloud runner、cloud ingest 与 morning compat 的临时 harness 只重定向模块入口到这些字节，测试断言与提交内测试文件相同。

CLI 复现示例：

```sh
node scripts/prism-executor-precheck.mjs \
  --input night/evidence/C03/executor-authority-input.json \
  --claim night/evidence/C03/write-claims-pass.json \
  --now 1797865200000 --json

node scripts/prism-executor-precheck.mjs \
  --input night/evidence/C03/executor-authority-input.json \
  --claim night/evidence/C03/write-claims-stale-owner.json \
  --now 1797865200000 --json
```

第一条应退出 0；第二条应退出 1，并分别给出 `executor_mismatch` 与 `generation_stale`。
