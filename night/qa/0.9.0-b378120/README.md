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

## A00-R3-R2 返修段（2026-12-23 20:20–21:10 +0800）

### R2 修复包（G07-R2/邮件/苏杭汇，行为验证全绿）

- **57427dbc G07-R2**：评审缺陷实证修复——locked:null 未知锁态穿透 run_retry（红测复现 running）→ 锁屏/灭屏实证门禁（未知一律 blocked_observation 明示阻塞）；宿主消费接缝——条件齐备调既有 mirror 执行器一次（executorId 持久领取、跨重启/跨进程去重、人工收回优先、失败恢复）；生产观测升级 scan→g07-observe 真实锁屏灭屏通道。测试 20/20，电池 247/247·1922
- **3097ad16 邮件台账**：多单持久化（替代最后一单覆盖）、迟到回复跨重启补匹配去重、两独立进程共享台账回放、回执扫描接线 main.ts 渲染链路。台账测试 8/8
- **6e8fb4a4 苏杭汇动作环**：模拟授权→执行→回读→复盘全链；拒绝未授权/跨店授权禁执行（PARTYKING S5/S6 双分店隔离）/审批后仅一次/未知先查；芝小官店号注册校验；05采集→03复核→01汇报路由。动作环 9/9+注册表一致性锁定

### 版本核对发现与纠正（包1核心）

**R1 产物系「0.9.0 假桌面候选」实证作废**：R76 规约要求桌面构建必须显式 `--config src-tauri/tauri.desktop.conf.json`（4.0.0 交付版+externalBin sidecar），R1 构建脚本漏此参数——产出 0.9.0 文件名、Info.plist 0.9.0、包内无 sing-box。版本分层为有意设计：基线/移动 0.9.0（package.json/tauri.conf.json/Cargo.toml 三源一致），桌面交付叠加 4.0.0 使 NSIS SemverCompare 不对已部署 4.0.0 线产生降级语义。

**迁移证据**（installer.nsi 模板实证）：bundle identifier com.ldjx.accountmanager 跨品牌不变→数据目录保留；DetectLegacyNsisInstall+静默 `/UPDATE /S` 桥接移除 legacy 叠号项且保留数据；升级前停止运行中 sing-box（installer.nsi:773-775）。契约 packaging 87/87、silent-legacy-migration/bundle-id-data-preserved 双 PASS。

**sing-box 置备**：Windows 目标上游 release 摘要只读核验（darwin-arm64 与既有审计交叉一致），哈希门控置备 36,975,104B。

### R2 纠正重建（HEAD=6e8fb4a4，同提交）

| 平台 | 产物 | sha256 | 核验 |
|---|---|---|---|
| macOS | 折光_**4.0.0**_aarch64.dmg 34,504,920B | `6924c420fae4ee0904b2d0846f67bc26bc1fec82e5d4e6d9aa3699bbbafcac6b` | Info.plist 双版本字段 4.0.0；identifier 不变；sing-box 入包 Contents/MacOS/sing-box（34,034,098B 与钉版一致）；内嵌资产 index-Czu_MVM0.js 与 dist 精确一致（含 R2 全部修复） |
| Windows | 折光_**4.0.0**_x64-setup.exe 26,108,523B | `27b3ea8a04fcb4156fdf45e18197940abce7268e084b7a8d7f228bce1b9fc84f` | PE32 Nullsoft 有效；版本资源 4.0.0（UTF-16 双处）；installer.nsi:782 实嵌钉版 sing-box.exe；内嵌 exe 资产哈希同 mac |
| iOS | 静态库沿用 R1 `6984272e…`（不重构建） | — | 诚实依据：`git diff b259d3e..HEAD -- src-tauri/src Cargo.toml build.rs` 为空（R2 全 TS 层），移动端静态库不内嵌前端资产 |

**作废对照**：R1 0.9.0 假候选 mac `b0223628…`/win `f60f1139…`——文件保留作证据，不得作为交付候选。

**deviation 如实**：mac 契约 ideal 为 universal-apple-darwin，x86_64-apple-darwin rust target 未装（添加工具链组件属授权边界外变更），本轮 aarch64 单架构+正确叠加层，非 universal 偏差不冒充。

### R2 验证汇总

- 全量电池 **249/249 文件、1941/1941 通过、0 失败**（HEAD=6e8fb4a4）；tsc 0 错误；集成门禁 5/5
- 安装/启动/退出/回退/实机同步/真台账——维持未测/受阻如实记录，未因本轮任何进展冒充

### R4 终版重建（HEAD=9f0dcd5b，三端同码）

R4 全部修复（项1 构建可复现 `1dde64f9`/项2 苏杭汇真链 `5e36c6a0`+`0c9e85a7`/项3 邮件附件 `0c9e85a7`/项4 华为核验 `9f0dcd5b`）经 git diff 实证**纯 TS**——rust 层零改动。全部产物以最终提交重建，6e8fb4a4 旧包未复用。

| 平台 | 产物 | sha256 | 核验 |
|---|---|---|---|
| macOS | 折光_4.0.0_aarch64.dmg 34,540,989B | `4e83c7c1c9e8e499f911122a5dd57f3c2f45c06b3d806d2364f56cc5e2c74a28` | 内嵌终码资产 index-C3WEnnlv.js 与 dist 精确一致；sing-box 入包；双版本字段 4.0.0；rc=0 |
| Windows | 折光_4.0.0_x64-setup.exe 25,968,248B | `975b745f7cda972f83cf566b12f43ab321efa1afe125d8825c0e719823e12f65` | installer.nsi:782 实嵌钉版 sing-box；makensis 0 错误完成（缺失文件必 fatal，成功即嵌入证明）；与 21:03 结构对照一致（utf-16 产品名同位 45768）；主 exe 00:03 终码重嵌 |
| iOS | aarch64 静态库 153,093,752B + xcode 组装 | 组装结果见 A00-R4.md | rust 零改动；tauri ios build 受上游 bug #16563 阻断（device 构建误查模拟器 runtime）——手动等效组装：libapp.a 落位 Externals+xcodebuild release/iphoneos/CODE_SIGNING_ALLOWED=NO |

**deviation 如实**：
1. proc-macro dylib LINKEDIT 错位（rustc strip+Xcode27.3 ld 27200 组合缺陷）——`strip=none` 注入后仍有同 crate 坏件复编。决胜措施：同 crate 健康变体（符号表逐一比对一致，同 disambiguator）顶替坏文件名——**此为务实绕过非上游根治**，后续重建仍可能复发，需 rust/xcode 工具链升级或 ld_prime 经典链接器根治
2. makensis 经 tauri 管道调用挂起（0 CPU 疑似 pipe 阻塞）——手动前台执行成功，产物字节级核验
3. ios xcode build phase 的 node-tauri shim 与 rust 编译跳过为 gen/ 本地调整（gitignored 目录，不污染仓库）；模拟器 runtime 未安装（下载属系统组件变更，未越权）

安装/启动/退出/回退/实机同步/真台账——维持未测/受阻如实记录。

## A00-R4-1224-0142 终码三端重建记录(构建码 e1e38d87,2026-12-24 02:3x +0800)

| 平台 | 产物 | sha256 | 终码核验 |
|---|---|---|---|
| macOS | `src-tauri/target/release/bundle/dmg-signed/折光_4.0.0_aarch64.dmg` 39,081,585B | `e8b1d1f8801a5aad24a899aca6bfcfe7979987d2678f815471f97e6a8431c674` | 内嵌资产 index-CckfOUIH.js=dist 终码;codesign --verify --deep --strict PASS(Apple Development 证书);spctl rejected(origin 非 Developer ID,如实卡点) |
| Windows | `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/折光_4.0.0_x64-setup.exe` 26,075,544B | `cb0a36a10608251d963846fb31efdafe15e764f0fcf9b8765fc81c7188cad219` | makensis 零 error(仅 5050/6040 无害 warning);installer.nsi:782 实嵌钉版 sing-box(37MB sha 262572a3);tauri spawn makensis.exe ENOENT 环节由手动落尾接管 |
| iOS | `src-tauri/target/aarch64-apple-ios/release/bundle/ios/折光_0.9.0_ios-unsigned.ipa` 26,934,975B | `11b5f276fd174cfe15a166f7d3fa2ba87475a17dd30f15fc5e56430148c2cddf` | xcodebuild **BUILD SUCCEEDED**(CODE_SIGNING_ALLOWED=NO+OTHER_LDFLAGS=-lresolv);.app index.html 与 dist **逐字节一致**、资产 index-CckfOUIH.js 三端同码;CFBundleShortVersionString 0.9.0;无签名不可装机;ld 警告 ios27.3 库链 16.0 部署目标(运行时兼容性未实测) |

退修修复进包实证:苏杭汇真实回执适配/在途续跑/trace 台账展示、邮件强证据终态、dist-teamv2 出库——终码 e1e38d87 全部在内。安装/启动/实机验收原编号保留未测。

---

## A00-R4-1224-0238 生产配置退修补记(2026-12-24 凌晨)

### 项1 苏杭汇平行编号废除
- 复现:派单只读命令实测 3pass/9fail——main.ts 生产未传 opsChallenge,host 缺省空串签发必败
- 根因双层:缺省空串+consume 自签 `shh-` 前缀平行编号(下发经营席工单挑战是 loop 为 task.key 签发的另一个,回执永不可能对应)
- 修复:consume 复用 evaluateAndDispatch 真实签发的工单 opsExecution;测试由真实对外工单 spec 驱动(loop snapshot 生产台账视图)
- 在途持久化:ownerKey scope 隔离 localStorage;宿主重建按 opsExecutionStore 持久副本同源验证恢复——实证恢复续跑收敛+篡改副本挑战号零续跑零误判
- 默认配置 14/14、原样 16/16、关联套件全绿

### 项2 邮件强证据化
- 「吗」疑问中文词边界 `\b` 恒假漏判已修;reply 需明确回信证据不再兜底;失败词入否定;中间态补「等一下/排版中」
- 多单消息图归属歧义整批隔离;无关文本打断归属链
- main.ts pendingMedia/pending 持久化 `key+':review'` 重开可见,mailModal 待核渲染
- esbuild 实测派单精确输入 11/11,固化 19/19,邮件全套 45/45

### 项3 无凭据隔离构建
- 签名脚本移除 keychain 查询/身份择优——固定 ad-hoc;Apple Development 证据件 sha256 `e8b1d1f8…` 已备份保留(/tmp/r4238-evidence-prior-signed/),不作废记录仅供对照,不再作为信任凭证

### 三端终建(构建基点 4ccaaec0,src 至 HEAD 零改动同码锁定)
| 平台 | 产物 | sha256 | 核验 |
|---|---|---|---|
| macOS dmg-signed | 折光_4.0.0_aarch64.dmg 39.1MB | `216ef354873843ad249dfc6149c18d451b827f7755d665d670040edaa669c5ff` | codesign --verify --deep --strict PASS(adhoc);资产名嵌入命中;dist 含 0238 全部修复串;sing-box 32MB 入包;spctl rejected 如实(无凭据信任不可达) |
| Windows nsis | 折光_4.0.0_x64-setup.exe 26.0MB | `f5e39202efb91c737eddf1a5f1933a79e0b56cd7b1607b0edafaab4ad8458b8f` | makensis 手动落尾零 error;installer.nsi:782 钉版实嵌;cargo exe 69.7MB 本轮 03:01 |
| iOS ipa | 折光_0.9.0_ios-unsigned.ipa 26.9MB | `755ffcc421d54db67214acdc68d11feaf631a2c1bffc8c68b524216ac8a5111e` | xcodebuild **BUILD SUCCEEDED**(-lresolv 重注入+脚本幂等固化——gen/apple regen 丢失问题根除);index.html 与 dist 逐字节一致;资产字节级一致且含 0238 修复串;CODE_SIGNING_ALLOWED=NO 官方无签名路径 |

deviation 延续:tauri spawn makensis.exe ENOENT 上游未定性(脚本化手动落尾接管);proc-macro LINKEDIT 上游缺陷未根治(本轮编译未复发——strip=none 全链);iOS ld 警告两轮 UIUtilities/SwiftUICore framework 缺失警告(系统 SDK 层,xcodebuild 仍 SUCCEEDED,不影响产物结构)。未测项全部保留:安装/启动/退出/真台账/实机验收原编号不动。

## 0347 轮追加(追问与真实入口退修)

| 项 | 提交 | 证据 |
|---|---|---|
| 邮件三项(轮次机/UI归属/中间态) | 907ffbf4 | pipeline 纯函数 filterMailModalRows UI/测试同逻辑;ledger 有序轮次+去重+原回复不覆盖+真冲突禁发;派单精确输入 esbuild 实测全过;邮件全套 68/68 |
| 五店创建入口+指纹语义 | c93240b9+53a6bea6 | createShhActionIntent 唯一构造器;UI 工单看板「采集」按钮→面板→registry 上游唯一通道;在途归并同一机制;fresh_capture 三件套核验;宿主 19/19+UI 8/8+关联 64/64;重复闸正反 |

电池 2110 pass+1 skip+0 fail(0347 全量);tsc 0 错。

### 0347 三端终建产物(同码 53a6bea6,资产 index-BvNkjzZ5.js 三端一致)

| 平台 | sha256 | 核验要点 |
|---|---|---|
| macOS dmg 37.3MB | 326cc810af9ea6f23d8d7797e2669ce80c1d7a130f1049fdf29ab9c5af16da89 | codesign strict PASS(adhoc);资产嵌入;sing-box 入包;spctl rejected 如实 |
| Windows setup 24.9MB | 4f748cc41e664b2fee7af48822308946ebe759e0ce828a652a700766e8bf0a53 | 7z 终验 sing-box.exe 36975104 字节钉版实嵌;makensis 零 error |
| iOS ipa 25.7MB | 7b8d5e467b766e628902880e6ca5f7d1e48efb48ea225d2e06b66093a2555b57 | BUILD SUCCEEDED;index.html/资产字节级一致 |

---

# 0451 增量终验(串项错判与邮件逐件归属退修)

## 测试验证总账

- 全量电池 **2123 pass+1 skip+0 fail**(迟到修复后重跑);tsc 0 错
- 宿主 19/19(含席端接到正确请求直接证据);UI 14/14(串项冒领/维度错配/空指标/blocked 绿显/持久化重开跨重启/乱序矩阵)
- 邮件 modal-rows 14/14(派单端到端序列+迟到回信+渲染契约);邮件全套 73/73

## 三端终建(构建基点 ae509443;vite 资产 index-SHcc4tba.js;src 零改动锁定)

| 平台 | sha256 | 核验 |
|---|---|---|
| macOS dmg | `94256dc4e7831b44487543536885e33977f9054d875eb899eea7c87307d9ab5d` | codesign --verify --deep --strict PASS(adhoc 无凭据);资产名嵌入二进制;dist 含「在途冲突/无摘要媒体不放行」0451 修复特征串;spctl rejected 如实 |
| Windows setup 24.9MB | `40d4f932860f7505a48cffbdbbe3841da4f060c5b0fbdb59b5071a5741d7c87d` | makensis 手动落尾接管(tauri spawn ENOENT 上游未定性延续);7z 终验 sing-box.exe 36,975,104 字节**与钉版源 BYTE-MATCH**;主 exe 69,740,544 实嵌 |
| iOS ipa 27.1MB | `d7a924fe55c0943c4f237f99e5582c257cf29c7fef260e6f48c2d3cc3a4bfac1` | BUILD SUCCEEDED;index.html/资产 index-SHcc4tba.js 与 dist **byte-match**;0347 旧资产零残留;0.9.0 移动线 |

## 脚本固化

- build-ios-ipa.sh:go 工具链钉版路径幂等注入(mobile sing-box 编译依赖,缺失静默 panic 已堵);xcodegen 钉版注入;xcode-script SKIP 守卫模板漂移显式化(npm run→node 形态漂移实证);**dist→gen/apple/assets 显式同步**(tauri ios init 仅首拷,0347 旧资产滞留缺陷根治)

# 0553 增量终验(席端实收和业务证据退修)

## 测试验证总账(数据以终审电池为准)

- tsc 0 错;宿主 entrypoint 22/22(含 consume 生产路径补采闭环);UI collect 16/16(席端指令解析驱动);邮件 modal-rows 21/21(跨消息迟到回件矩阵);h09 patcher 5/5(fixture 真实化+幂等+漂移负例)
- 0451 尾款根治:c526467a 显式中止引入后未重跑电池——h09 fixture 缺真实 xcode-script 段漂移 fail 漏网,本轮 fixture 真实化修复并增强矩阵(非削弱:3 例→5 例含负例)

## 项修复证据

### 项1 席端指令四维要素(派单实测四者皆无→全链修复)
- `buildOpsFiveStoreDispatchContent` 写入采集动作/资源(唯一许可目标)/补采维度——资源真值源为入口注册表,subtask 泛化占位不充当采集目标;指令缺目标时明示「席端不得凭猜测行动」
- loop 透传 shhAction 意图(subtask 级);UI 挂接目标闸:任务无意图或意图与入口不符→拒绝并提示创建独立待审批任务,绝不挂接冒领
- 测试席端完全从实际收到的指令解析资源/动作(seatParseDispatchObjective),makeDeliverEnvelope 补答案缺省废除——UI 套件 addDeliverProof 内部 seedDispatchInstruction 用生产同一构造函数下发指令

### 项2 核销业务指标核验+采集事实闭环
- `OPS_FIVESTORE_METRIC_KEYS` 扩展业务指标;executor 按入口核验必需字段——payment_verify 只收到 newReviews 不得判核销(派单精确输入实证);合法零有效、缺证据/无关指标/无注册口径一律明示未验证;敏感财务原件不进群(指标仅计数)
- coverageCollected 闭环:coverage_recover 永不收敛根治——trace 入账维度物化(consume base 注册表映射),deriveShhCoverageCollected 零依赖派生;consume 生产路径与 UI 路径同源注入;**intent 自称已采不构成事实**(上游无从知道,自称即伪造面);同维度补齐再评估能结束、异维度不顶数——UI/consume 双路径实证

### 项3 跨 user 消息迟到回件恢复
- next 切块硬截断根治:collectMailModalRows 分段归属——最后派单指令为锚(跟进重置跨轮去重),首段块语境宽松(0451 语义保留),后续段严格归属(明确单号/台账媒体,闲聊绝不放行);异单/歧义/逐件存证全段统一
- 派单精确场景实证:本单派单→用户另问排期→assistant 明确 EF01 回件携已绑定图——正文图片均恢复显示

### 项4 构建脚本私人路径清除
- ios/win 脚本 /Users/ 硬编码零残留:PRISM_GO_BIN/PRISM_XCODEGEN_BIN/PRISM_WINRES_BIN/PRISM_MAKENSIS/PRISM_CROSS_SHIM env 优先→PATH→通用候选;均无明确报缺+配置提示;env 注入实证(本轮三端构建即经此路径)

## 三端终建(构建基点 8f8ed29c;vite 资产 index-BVehZm1a.js)

| 平台 | sha256 | 核验 |
|---|---|---|
| macOS dmg 37.3MB | `666f0dc47b2524d67731f9933cd62fc32ee25281f588db7d706c6fd5f83ba6ab` | codesign --verify --deep --strict PASS(adhoc);资产名嵌入二进制;dist 0553 特征串(采集资源唯一许可目标/必需字段/requireAttribution)全 FOUND;spctl rejected 如实 |
| Windows setup 24.9MB | `13331b01866c65e06deb3248af7b1f1357c89c285d6c14c497be9c20b566184e` | sing-box.exe 36,975,104 字节与钉版源 BYTE-MATCH;主 exe 资产名 index-BVehZm1a 一致 |
| iOS ipa 28.4MB | `739495da4685cd9b08918854f127858147ed155a34c169e2e07387b61a29a58a` | BUILD SUCCEEDED(rc=0);index.html/资产与 dist **BYTE-MATCH**;index-*.js 唯一零旧残留;env 发现注入实证 |


---

# A00-R4-1224-0653 续跑维度和跨店串用和原件相反

## 项1 续跑 trace 维度贯穿
- 复现:真实执行后 resumed executed 但维度缺失,collected.rows 空,再评估仍 recollect_required
- 修复:ShhActionIntent.coverageDimension 全链贯穿(创建参数→在途凭据→host.ts:1080 恢复续跑→续跑 trace 入账物化);宿主正例直接 seed 模式废除,三幕真实续跑闭环
- 复验矩阵:重启(直采 review 跨重启守恒)/迟到(超挑战窗即拒不入已采)/重复(在途闸)/缺项(异维度不顶数)/失败不入已采(derive 仅 executed+reviewed)

## 项2a 跨日跨店串用禁止
- assessShhCoverage 四维比对(店/平台/业务日/维度);行缺上下文不得补齐;30天前异店异平台行 recollect_required 实证
- UI core 总取首项修复(按真实目标选中);核验类注册表不再携带 coverageDimension(不得不当充当商品采集);PARTYKING S5/S6 隔离实证
- dispatch 套件异上下文反例矩阵:异店/异平台/30天前/缺上下文行一律无效

## 项2b 核销原件内容相反不得判过
- 复现:申报 0/3 原件 87/99——附件完整竟核验通过
- 修复:parseOpsOriginalReport/buildOpsOriginalReport 协议层真实报表形状;executor 字节核验后业务事实核验——上下文矛盾失败/申报不一致失败/不支持解析待核/缺字段待核;合法零正例保留,正例全部结构化同源原件(测试基建信封即事实源自动派生)
- 敏感防护:本地只读核验,原件内容不进群不外发,失败原因不带原件值

## 项2c 曝光口径+指令字段名对齐
- 曝光 people(曝光人数,对齐既有报表数据源)+visitorCount(访问人数);转化 clickCount 分母/conversionCount 分子;必需字段全命中缺一即缺项(合法零有效)
- 指令按动作精确「回执必需字段:」行——单一真值源同名,泛称 verified/pending 废除;席端替身按指令字段行解析回报——错位即红实证闭环

## 尾款根治
- dispatch/action-loop 套件 assessShhCoverage 语义升级尾款:rows 补四维上下文真实化+反例矩阵增强(非削弱)

## 终验(0653)
- 关联套件:entrypoint 29/29、UI 17/17、dispatch 24/24、action-loop 10/10、ops-host 30/30、ledger 10/10;tsc 0 错
- 全量电池 **2150 pass+1 skip+0 fail**;tsc 0 错
- 三端终建(vite 资产 index-DARyuoE0.js 三端一致):
  - macOS dmg 37.3MB sha256 1a230610c7ac…(dmg-signed)codesign strict PASS(adhoc),spctl rejected 如实
  - Windows setup 24.9MB sha256 6f4b2711bebe…sing-box 36,975,104 字节钉版 BYTE-MATCH(7zz 终验)
  - iOS ipa 27.1MB sha256 9c4bb4594238…BUILD SUCCEEDED,index.html/资产 dist BYTE-MATCH 零旧残留


---

# A00-R4-1224-0754 验收档案补录

## 项一 补采目标串项根治
- 复现:coverage_recover 双工单同 entrypoint——商品补采串到评价任务;维度缺失反猜测执行
- 修复:维度绑定闸(缺失阻塞「缺维度不得猜测」/不一致实名阻塞原任务保留零派发);双维匹配选中(迭代同匹配 entrypoint+维度);续跑归因断裂根治(凭据携带 subtaskId,actionId 冒充废除)
- 夹具纪律:维度必须解析自实际派发指令,调用参数与指令不一致即抛错;双任务测试真实生产时序(宿主双指令种子+挂接选对+回执全环归属)

## 项二 首次建单真实入口
- 坐实:prismCreateWorkOrder 从未创建带目标待审批采集子任务——无正式入口
- 新模块 src/prism-shh-collect-request.ts:普通工单选目标/店/平台/业务日/维度→校验纪律对齐 validateOpsFiveStoreWorkOrder→待审批采集请求
- UI:采集面板建单表单+审批页待审批渲染批准/拒绝绑定;语义:未批零执行/批后只派一次/拒绝零执行可重开/重复拒绝/未知诚实

## 项三 五品牌六实体延展
- 矩阵四幕:dispatched 归属严格→claim+deliver 回执原件核验 executed→readback+03复核 reviewed+经营入账→再开不重派/不重复入账/复盘守恒
- PARTYKING 双店各自独立收敛入账名严格区分;芝小官核对在案;平台 I/O 边界如实注明
- 信封形状残缺三处根治:deliver 席位实名载体/evidenceRef+receiptText/营业数据页全量指标同源

## 终验(0754)
- 关联套件:entrypoint 33/33、UI 21/21、ops-host 30/30、action-loop 10/10、ops-dispatch 24/24;tsc 0 错
- 全量电池 **2157 pass+1 skip+0 fail**(rc=0)
- 三端终建(vite 资产 index-CKJqf9DZ.js 三端一致):
  - macOS dmg 39.1MB sha256 06deb86a1293…(dmg-signed)codesign strict PASS(adhoc),spctl rejected 如实
  - Windows setup 26.1MB sha256 0bc513cd4d89…sing-box 36,975,104 字节钉版 BYTE-MATCH(7zz 终验),主 exe 资产名三端一致零旧残留
  - iOS ipa 27.1MB sha256 a0bdcfce234f…BUILD SUCCEEDED,index.html/资产 dist BYTE-MATCH 零旧残留

# A00-R4-1224-0850 验收档案补录

## 项1a 机器注册表正式入口

- `registerOpsMachineTransition` 受控登记:实名 attestedBy+证据引用必填,校验同源 normalize,替换须显式确认,审计留痕
- 审批页部署登记区恒渲染:查看现行+审计+受控登记;非浏览器上下文缺防
- 负例矩阵:空白/泛机/无证据/时序倒置/同机/未确认替换 一律拒绝
- 测试基建手工写存储废除——一律走正式入口

## 项1b 席位按岗位台账路由

- MUSE_STORE_ROUTES 实名路由:苏杭汇/PARTYKING→02、江南公社→07、海屿季→08、芝小官→09
- 六地点两平台有效组合信封席位实证;缺席位阻塞不静默转 02(江南公社无 07 端点反例)
- 审批页卡片显示实际目标席+执行设备

## 项1c 工单绑定一致性

- 提交闸:工单绑定店/平台与目标冲突即拒(S2 工单提 S1 派单复现拒绝)
- 审批当刻回读原工单:已完成/已撤销/拍板漂移/目标漂移不得派发(零信封实证)
- 面板绑定初始化限定范围+显式选择闸;main.ts S1 默认来客废除

## 项2 结果未知不得重复派单

- reconcile-first 根闸:稳定请求号核对原群官方回读,信封已在即收尾不重发
- processing 逐步持久化(exec-order/grant/envelope-sending/send-result-unknown)
- 快速重复闸精化:60s 新鲜在途拒绝;send-result-unknown 已完结态豁免——明确失败重试全链幂等
- 五场景矩阵:结果丢失/快速重复/进程重开/明确失败/正常一次通过
- dispatchToGroup skipWorkOrder:拍板信封不触发通用派活工单;真实 UI 绑定测试实证无多余工单收件人
- 拒绝时临时授权收束:审批契约正式撤销+原因留痕,三链一致实证

## 终验(0850)

- 关联:entrypoint 43/43、approval-collect-binding 3/3(新增)、UI 21/21、ops-host 30/30、action-loop 10/10、ops-dispatch 24/24、approval-inbox 15/15、unknown-ui 1/1、dirty-sync 2/2;tsc 0 错
- 全量电池(终审终码)**2170 pass+1 skip+0 fail** rc=0
- 三端终建 vite 资产 `index-ByrO1akt.js` 一致:
  - macOS dmg 39,080,637 字节 sha256 `5e294b0c16dc…` codesign strict PASS(adhoc)/spctl rejected 如实
  - Windows setup 26,079,907 字节 sha256 `bd1eac8deb6c…` sing-box BYTE-MATCH/主 exe 资产一致零旧残留
  - iOS ipa 28,469,791 字节 sha256 `7f30a0c398b9…` index.html/资产 BYTE-MATCH 零旧残留
- iOS 构建路径纠正:build-ios-unsigned.sh 缺 cli-options-server.json 供应(xcode-script 重入失败 rc=65)——实走 build-ios-ipa.sh(cargo 手工编译+SKIP 守卫)与历轮一致,unsigned 脚本缺陷如实记录在案未入库修复


# A00-R4-1224-1101 验收档案补录

## 回读滞后重复审批根治

- 复现:快照 messages 清空(群已写入客户端未刷新)重试——修复前信封 2/授权 2
- 层1 可信回读:get_manager_state 权威通道裁决 found/unavailable/absent——快照旧/分页/离线不重发不报成功,明确未发送才放行
- 层2 原子在途:accepting 写入与快速闸同同步片+先于一切 await——并行双击互斥实证
- 层3 发送端去重:写入前权威自查,已在即跳过收尾
- 补强:发送抛错视同未知落账;终态成功同步 persist

## 终验(1101)

- entrypoint 48/48、binding 4/4、关联全绿、tsc 0 错
- 电池 **2176 pass+1 skip+0 fail** rc=0
- 三端 vite 资产 `index-CI7ZZ_Cv.js` 一致:mac dmg 38,781,771B `dedf11a7…` / win setup 26,075,647B `acf4ff26…` sing-box BYTE-MATCH / ios ipa 28,469,704B `5f1bd36c…` BYTE-MATCH 零旧残留

---

# A00-R4-1224-1207 审批原件匹配 验收补录

## 根因双层

1. **判定过宽**:1134 全史查询以裸 token(`pending-{请求号}`)INSTR 命中即认回执——任何含请求号字符串的普通消息(进展备注/引用/相似编号)均被误中,approveMessageId 张冠李戴,状态冒充 approved 而正式信封为零。
2. **LIMIT 8 截断结构缺陷**:含针噪声占满粗筛限额则真信封丢失——前 8 条噪声后真信封不可达。

## 修复与验证

- `isFormalOpsEnvelopeMessage` 统一严格判定(单一真值源,TS 侧):同群/正式本人派单(user 无 sender)/status done/MARKER 前缀/JSON 完整结构/schema+messageId 精确相等/subtasks 齐备/原任务范围 opsProfile 一致。缓存快照扫描、全史候选过滤、发送前自查三处共用。
- rust `find_message_ids_by_content` 去 LIMIT 返 (id,position,payload)——粗筛机制(全史覆盖/群作用域/跨重启)归存储层,严格判定归调用方;1134 三处权限登记保留。
- 反例矩阵 8 类噪声(备注/他席引用/相似编号/重复转发/JSON 残缺/缺 loop/错误状态/范围漂移)逐一实证不算回执;前 10 噪声先置真信封仍找回;确认未发送放行全链且 approveMessageId 必指真实正式信封。
- 隔离 SQLite 11/11、entrypoint 56/56、binding 4/4、关联套件全绿、tsc 0 错、终审电池 2184 pass+1 skip+0 fail。

## 终码

`65deb388`(+权限补登 `8de2144f` 同批推送)。vite 资产 `index-CPQt2LXt.js` 三端一致。mac/win/iOS 终验数据见回执终稿。mac 核验澄清:包内 `index-BbZBz4S-.js` 串位于 sing-box 钉版二进制(上游固有序列非我方资产),主二进制唯一嵌入终码资产。

187 项验收编号保留未动;安装/启动/实机验收原列缺口不变。

---

# A00-R4-1224-1309 拒绝误记批准 验收补录

根因三层:判定未核动作/决策/scope/子单要件(reject+异决策误批);发送前自查 conflict/unavailable 穿透(1101 遗留洞);首次 approve 不做全史回读,出窗冲突穿透编排。

修复:三类分类统一判定(缓存/全史/发送前)+统一回读全请求化+发送前补闸+在途不变量重排守恒(并行互斥实证)+冲突优先于有效。变异矩阵 17 例逐一冲突保留待核;跨重启出窗守恒。电池 2187 pass+1 skip+0 fail,tsc 0 错。

**待重建**:本单修复未入包——八单复验整合后统一三端重建;1207 现行三端产物不含本单修复,如实标明。187 项编号保留。

---

# A00-R4-1224-1337 统一整合与三端封装 验收补录

八单(C24-G01/G02/G03/G04/G05/G06/D01/E04)hash 核对符派单,cherry-pick -x 线性整合 13 提交,内容等价核验全过零漂移。整合冲突四项解剖闭合:funnelTrace 越窗过滤真缺陷修复(含端点+四个月网格独立)、测试切片启发式结构化、P0-1 精确化+空匹配补强、H04 夹具跟进 G01 新约。电池 2256 pass+1 skip+0 fail,tsc 0 错,八单关联 68/68,rust 585+1 环境依赖。三端同码重建:index-qNzpwFCS.js 三端一致;mac strict PASS(adhoc)/spctl rejected 如实;win sing-box 钉版 BYTE-MATCH+G06 makensis PATH 注入生效;iOS BYTE-MATCH+首屏折光实证。187 项编号保留。
