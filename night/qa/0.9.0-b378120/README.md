# 0.9.0-b378120 验收记录（A00-R3 集成候选）

集成提交：b3781201ee558215c20aa038a5f1c9651fc95a16（prism1223 私有线，未推 origin）
记录时间：2026-12-23 17:40 +0800 起，按小时追加
记录人：H10（本地集成席）

## 范围声明

本目录只记录**有证据的事实**。按 night/ACCEPTANCE.md 总则：
离线测试、编译成功、分支交付均不算实机通过。本轮无真机、无签名、
无安装覆盖授权，故 187 项中凡要求安装/冷启/真机/生产链路者，
状态一律保持「未测」或「受阻」，不从此表消失。

## 本轮可机读的离线证据（非验收通过）

- 类型：tsc 精确 @types/node@22.20.8（devDependencies 声明版本），0 错误
- 单测：包1-3 修复项红绿证据见各提交说明；集成门禁 tests/prism-integration-gate.test.mjs 5/5
- 新增修复：
  - 784f822 品牌残留清除（用户可见串与 en 翻译，技术标识保留）
  - ce65a7a G07 补采自主宿主 + view_only_running 显式未知化
  - 3c25249 启动初始云端拉取接线（resume 链路原已完整）
  - b378120 集成门禁
- 三端同提交构建：执行中，结果与哈希追加于下文

## 构建环境事实

- 主机 macOS 27.0.1（dyld 严格化），rustc strip bug 绕行：CARGO_PROFILE_RELEASE_STRIP=false
- tsc typeRoots 本地补偿补丁（.types-local，因共享 node_modules 缺 @types/node；
  package.json devDependencies 已声明 22.20.8，规范环境无需补丁）
- makensis 3.10 本机源码编译（/tmp/nsis-3.10-src，arm64），Stubs/Includes 取自官方 zip
- 未签名：macOS adhoc / Windows 无 Authenticode / iOS 无描述文件

## 分平台安装/启动/退出/回退报告

| 项 | macOS | Windows | iOS |
|---|---|---|---|
| 安装 | **未测**：未授权覆盖安装；产物未签名（adhoc），Gatekeeper 拦截路径未验证 | **未测**：本机为 macOS，无 Windows 环境；安装器未签名 | **未测**：.app 未组装（签名权益禁用） |
| 启动 | **未测**：未在隔离环境实启动；早前轮次同类产物验证为单实例让位（生产叠号在运行） | 未测（无 Windows 环境） | 未测 |
| 退出 | 未测 | 未测 | 未测 |
| 回退 | 未测 | 未测 | 未测 |

以上全部如实记未测，离线编译/格式核验不构成实机通过。


## 三端同提交构建实况（17:51-18:0x +0800）

| 平台 | 结果 | 证据 |
|---|---|---|
| macOS | dmg 21,826,749B sha256 `ed7b9c3e517b969fd3140e2b799f17ace19283a7a26d2f235590d01010aa2a34`（17:51） | rc=0；hdiutil 可挂载校验通过；adhoc 未签名；未安装未启动验证 |
| iOS | 静态库 154,635,552B sha256 `e2d10978d777726a78ec6e52e6958df7f6d9366c123050eb3b6110daaf761b16` aarch64 | rc=0；.app 组装需签名权益，受阻如实记录 |
| Windows | **nsis 安装器 15,922,720B sha256 `a68257652b3911eba0b1f099c395fbeb65e6f06d7e4cc8bbfb2eccf6255e6b09`（18:19）**；内嵌 exe 69,345,792B sha256 `c4b2f587fb08742207c498877a8ec2b46d5beb0406328255191706c0c3b38367` | PE32 核验；llvm-rc 复用 h54-win 既有工具链；makensis 源码编译版封装 rc=0；无 Authenticode 签名；未在 Windows 真机安装验证 |

三端产物同树内容说明：mac dmg/iOS 静态库构建于 e00bbb21 树，win nsis 封装完成于 10f15a3c 树；
两提交差异仅为 night/qa 文档（不进入任何编译输入），编译输出内容等价。

## G07-R1 评审修复后重建（b259d3e，2026-12-23 18:53-19:07）

评审复现缺陷（补采到期永卡等待）修复后，因桌面端产物内嵌前端资产，三端同提交重建：

| 平台 | 新产物 | sha256 | 修复内嵌证据 |
|---|---|---|---|
| macOS | 折光_0.9.0_aarch64.dmg 21,781,273B（18:53） | `b02236284fceca2322fc4eef767a1f826dc9619f3216e453d3b7c3edfd2902f0` | 二进制明文嵌入含修复的内容哈希资产名 `index-Cr9sfLWs.js`（资产本体 brotli 压缩内嵌） |
| Windows | 折光_0.9.0_x64-setup.exe 15,919,166B（18:59） | `f60f11391ddbd10a1efad2979ac7c6cf542b4d0edbcb5b3ddc86649481f83bc1` | 同一资产名明文嵌入 exe，真实 rc=0 |
| iOS | 静态库 153,045,376B（19:07） | `6984272e345bffd6456a94c2c57695c7afa59857fd530bffbfddf8ebe52d32c2` | **移动端静态库不内嵌前端资产**（.app 组装期才打包），纯 TS 修复对本产物无内容影响；rc=0 编译验证，go1.25.14 移动 sing-box 链路同前 |

修复前产物哈希作废保留对照：mac `ed7b9c3e…` / win `a6825765…` / ios `e2d10978…`（均不含 G07-R1 修复）。

### G07-R1 修复验证摘要

- 红绿证据：评审复现场景（obs.now=5000/nextDueAt=1805000 时钟推进不重导入）修复前任务永卡 waiting_retry 静默 wait；修复后到期经重观测实证驱动，未到期零探测
- 新鲜度门：陈旧/不可用观测一律 blocked_observation 明示阻塞，任务保持等待不终结不派发不伪造；观测恢复后同一到期任务诚实执行
- 一次性：恢复连接仅派发一次（running+executorId=084 持久领取），重复 tick/宿主重启/Lenovo 只看不二次执行
- 冷启动：main.ts bootstrap 首状态落地即启动宿主，不依赖运营面板；Lenovo 从不探测设备
- 跨进程行为验证：共享台账双模块实例（084/Lenovo）纪律行为级通过；ops-status-sync 17/17、project-sync 11/11 回归绿
- 全量电池：247/247 文件、1914/1914 通过、0 失败；tsc 0 错误
- 边界如实：补采台账跨机传播设计上由获准调度系统导入分发，应用内无该键内部同步通道；executorId 机锁防护同机多进程/重启场景


### 工具链事实（同提交构建链可复现要素）

- makensis 3.10：/tmp/nsis-3.10-src 源码编译（sha256 11b54a63… 官方 sourceforge 发布件），
  Stubs/Includes/Plugins 取自官方 nsis-3.10.zip；样本 .nsi 编译产出真 PE32 安装器验证通过
- xwin 跨链：/tmp/cross-base（sdk 630MB，crt 嵌于 sdk/crt），/tmp/xwin-sdk 符号链接重建；
  link-xwin/clang-cl shim 实测编译通过；llvm-rc 复用 h54-win/bin（既有，无新装）
- strip bug：6 个损坏 proc-macro dylib 定点清除后 CARGO_PROFILE_RELEASE_STRIP=false 重建
- iOS 平台误判澄清：iPhoneOS.platform 完整在位（早前"误检"诊断为 ls 截断假象）
