# R76-DEPLOY-1026 八机部署准备层

本文件是 `prism1221/deploy-960762f` 的部署准备说明。它只描述离线输入、阻断条件和未来获授权后的执行顺序；本仓库内没有任何真实主机地址、凭据、账号、验证码、生产网络操作或部署成功声明。

## 1. 与既有 E04/C03 的边界

- E04 已提供七云 `01/02/03/04/05/10/11` 的 dry-run 默认、批准校验、备份、分批 apply、探针健康回读和失败回滚。本层不复制这套编排，而是在它前面加八机部署门。
- C03 已提供七云加五店机 `windows` 的执行权互斥与舰队清单预检。本层通过 `scripts/prism-executor-authority.mjs` 复用该评估，不重新实现执行权规则。
- 新增内容仅限于：独立 SSH 管理适配边界、八机只读清单验证、境内外两路目的地矩阵、目标制品/签名证据门槛、187 项验收证据口径准备和真实缺口清单。

## 2. 八机模型

部署舰队固定为八台：

```text
01, 02, 03, 04, 05, 10, 11, windows
```

其中 `windows` 是五店机执行端标识。七云是应用部署目标；五店机在本层参与只读预检、执行权互斥、版本哈希、备份恢复能力和出口对照证据，不作为七云制品的 apply 目标。

## 3. 独立 SSH 管理适配

新模块：`src/prism-seven-cloud-ssh-mgmt.ts`

安全边界：

- 配置 schema 固定为 `prism-seven-cloud-ssh-v1`，协议固定为 `prism-ssh-mgmt-v1`。
- 必须显式提供八机 SSH 用户、主机、端口、管理身份和 `knownHostsFile`；禁止隐式信任主机密钥。
- 禁止 `password`、`passphrase`、`privateKey`、`identityFile`、`keyFile`、`token`、`secret` 等字段出现在配置任何层级。
- OpenSSH 只在将来明确授权后由 `createOpenSshRunner` 启动；参数固定含 `BatchMode=yes`、`StrictHostKeyChecking=yes` 和超时。模块导入不会触网。
- 测试和离线验证必须注入命令执行器；注入结果只证明协议处理，不证明真实服务器可用。
- 每次命令产生审计事件：机器、操作、目标 SHA-256、远端命令、退出码、字节数、耗时和错误。审计不记录原始用户@主机，不记录 stdout/stderr 内容。
- apply 前逐台检查 `domestic` 与 `overseas` 两个目的地；未知、直连、错配、过期或无证据均阻断，且不得进入 `stage-install`。
- 出口探针和恢复复核必须返回与配置一致的真实业务 `appId`；错应用、unknown/direct 备份出口或恢复后应用不符均失败关闭。
- 制品 `verify-artifact` 在每台目标机本机管理通道完成，不用云 01 的结果代替其他机器；通过后才允许该目标机 `stage-install`。
- restore 命令携带完整脱敏快照的 base64url 编码，不使用不可执行的“仅哈希引用”。

远端 helper 目前不存在已核实实现，因此真实服务器可用性仍是 `unverified`。

## 4. 八机只读清单

新模块：`src/prism-seven-cloud-fleet-prep.ts`

`prism-fleet-readonly-v1` 每台机器必须带来：

- 管理身份、独立 SSH 可达性和管理/业务通道独立性；
- 真实业务进程 `appId/processName/serviceUnit`，运行中必须有独立 PID 证据；
- 当前制品版本、64 位 SHA-256、来源和签名状态；
- 磁盘只读证据；
- 备份能力、恢复能力、可回退版本和回退制品摘要；
- `inFlightWrites = 0`；
- `domestic` 与 `overseas` 两个目的地各自的新鲜证据编号、观察时间、实际出口和独立性。

出口规则按**应用目的地**判定，不按主机编号臆造：

| 应用目的地 | 期望出口 |
|---|---|
| `domestic` | `five-store` |
| `overseas` | `vultr` |

因此每台机器都需要两路证据；境内机也要核境外目的地，境外机也要核境内目的地。`unknown`、`direct`、`usedDirect=true`、错配、过期、缺证据或管理不独立都阻断。清单中如出现 `ip route`、`route add`、`netsh`、`iptables`、默认网关/默认路由变更等文本，也直接阻断：本层禁止全机改路由。

## 5. 离线命令

```bash
node --experimental-strip-types scripts/prism-seven-cloud-deploy-prep.mjs --action schema
node --experimental-strip-types scripts/prism-seven-cloud-deploy-prep.mjs --action checklist
node --experimental-strip-types scripts/prism-seven-cloud-deploy-prep.mjs --action precheck \
  --inventory /path/to/fleet-readonly.json \
  --executor-authority /path/to/executor-authority.json \
  --ssh-config /path/to/ssh-management.json
```

约束：

- 三个输入都必须由既有授权管理面或操作员在仓库外提供；本分支不提交真实端点。
- `--action precheck` 只读这些 JSON 文件并评估阻断条件，不发起 SSH、不安装、不部署。
- 输出 `ok=true` 也只表示离线材料和阻断条件检查通过；`deploymentClaimed` 恒为 `false`，`serverAvailability` 恒为 `unverified`。
- 目前仓库没有真实输入，所以缺输入时失败关闭是预期行为。

## 6. live deploy 入口强制门禁

`scripts/prism-seven-cloud-deploy.mjs --live --apply --action deploy` 在创建管理执行器、审计文件、备份文件或任何远端变更前，必须先同时提供：

```text
--inventory /path/to/prism-fleet-readonly-v1.json
--target-artifact /path/to/target-artifact-evidence.json
```

入口会失败关闭地核验：八机清单新鲜且包含五店机 `windows`；每机两路目的地证据未过期、未直连、未错配；备份/恢复和回退版本摘要齐全；目标制品签名与可安装证据有效；目标制品版本和 SHA-256 与管理面实际待部署制品、`config.nonsecret.json` 中七云 `desiredVersion` 完全一致。任一不满足时不得产生管理写、审计写、备份写或安装写。

该门禁只适用于真实 live deploy。`--simulate` 仍是独立 simulation-only 路径，不能凭模拟结果进入 live；既有批准文件、备份落盘、失败逆序恢复和回滚复核保持原门槛。`runGatedDeployment` 只承认结构完整的显式 `ok=true` 部署结果；`undefined`、`null`、`false`、空对象、畸形数组、异常或任何 `deploymentClaimed=true` 都明确失败，且包装结果永远不声称真实部署。

## 7. 灰度顺序

`buildGrayRolloutPlan()` 输出的顺序是：

1. 八机只读预检；
2. 七云逐台备份与回读；
3. `01` 首台灰度；
4. `02/03` 境内批；
5. `04/05` 境内批；
6. `10/11` 境外批；
7. 八机最终健康回读；
8. 条件性失败恢复：逆序恢复备份、复核版本/进程/出口，无法恢复即停止扩面并保留管理通道。

每一步都要求健康回读。所有改应用的步骤都要求可回滚。错店、越权、重复执行、出口错配、假成功、直连、不能回退或缺证据即停止扩面。

## 8. 非本机三端构建与签名现状

已只读核对 `prism1221/build-960762f @ 6e6df9fcc3e2691e083bfe4c750d502841e3a398`：

- workflow 仅 `workflow_dispatch`，处于非默认分支，未注册为可手动触发项；本轮未运行。
- 既有获授权且明确无额外费用的非本机构建资源仍未确认。
- macOS 产物未提供有效签名/公证证据时，不得计为 Gatekeeper 默认可安装。
- Windows 产物未提供 Authenticode `Valid` 时，不得计为默认可安装；SmartScreen 声誉还需单列。
- iOS 构建脚本明确禁用签名并删除 `_CodeSignature`；unsigned IPA 只能算编译证据，不能算设备安装证据。无 `embedded.mobileprovision`、设备资格和有效期时阻断。
- TypeScript 类型检查链路也未可安装性验证：`package-lock.json` 当前没有 `@types/node`，而既有部署管理代码使用 `node:crypto`、`node:child_process`、`node:fs`、`node:readline`。由于获授权非本机构建环境未确认，`tsc --noEmit` 尚未按同一集成 SHA 实测通过；如需补固定版本类型依赖和锁文件，必须单独审批，不能在本任务中联网安装或臆造 integrity。

这些缺口已机读列入 `deploy/seven-cloud/deployment-gaps.json`。不得用离线脚本、模拟进程或未签名编译产物替代安装验收。

## 9. 187 项验收证据口径

分类计数固定为：

| 分类 | 项数 |
|---|---:|
| 原任务回归 | 28 |
| 三端安装包与安装 | 21 |
| 八机部署 | 56 |
| 云桌面窗口 | 35 |
| 五店十分钟业务窗 | 30 |
| 实机业务 | 17 |
| 合计 | 187 |

本层只准备证据格式和部署相关清单，当前全部仍是“未测”，通过数为 0。`buildAcceptance187Prep().rows` 生成 187 个唯一编号骨架（28 项原任务回归、21 项三端安装、56 项八机部署、35 项云桌面窗口、30 项五店十分钟业务窗、17 项实机业务），详细验收要求仍以 `night/ACCEPTANCE.md` 原文为准。每条实测记录必须含：编号、机器、操作者、时间、步骤、任务号、预期、实测、证据引用、判定、失败原因、修复提交、复测、独立复核人。

## 10. H09 范围修正：双机新目标不替代旧分母

本节是范围修正，不声明任何新部署已经完成。`01/02/03/04/05/10/11` 与五店机的 56 项仍保留为 187 项历史验收分母；但本轮新目标是 Lenovo 与 084 双机，`105` 训练机、新版七云训练机和旧七云都不得替代新目标证据。

双机联通时，商家国内流量必须经 `084`；双机分离时，各机国内流量为 `local-direct`；国外目的地、Muse 与折光控制/同步流量在两种拓扑下均必须走既有 `vultr`。不接受整机路由或默认网关变更作为证据。Lenovo+084 的机读清单、四路矩阵和回滚顺序见 `deploy/dual-machine/README.md`、`deploy/dual-machine/verification-plan.json` 与 `scripts/prism-dual-machine-route-check.mjs`。在真实快照、批准文件、备份/恢复证据和维护窗口出现前，双机门禁保持失败关闭。
