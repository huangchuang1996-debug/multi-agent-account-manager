# H08-R4 离线测试证据

日期：2026-12-22（夜班）｜分支：`prism1221/H08`｜代码提交：`0bd4b5f14138aa50ae198ef9326965b4ef1ac06f`（父 `e22b252`）

## 一、正向验证（入库对象重跑）

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 运行器端到端（删 dist→esbuild 重建→全量） | **exit 0，59/59 pass，fail 0** | `/tmp/h08r4-objrun.log`；对象自提交 `0bd4b5f` 提取后重跑同结果 |
| 构成 | 45 功能 + 7 R3 扫描 + **7 R4 扫描/镜像** | tests/h08-persona-init-scan.test.mjs |
| 删 dist 直跑（不重建） | exit 1 诚实失败 | 证明测试真依赖当前源码打包产物，非预存污染 |
| rustfmt stdin 解析验证 | 6/6 改动文件 exit 0 | enterprise/cloud_sync/auth_providers/notes_desktop_tools/group_chat/tests |

## 二、负向对照（R3 基线 `e22b252` + 同一套 R4 测试）

- **exit 1，pass 51 / fail 8**，失败清单精确：
  1. R3 成员变更不继承（断言已跟进 R4 纯函数形态，基线无纯函数）
  2. R3 不可信导入不继承（断言跟进 retained_persona_configs 命名，基线为 local_persona_configs 全量保留缺陷形态）
  3. R4 备份合并：成员资格过滤保留
  4. R4 纯函数语义与三路径复用
  5. R4 同步事件接收/新建/载荷
  6. R4 同步包导入清空+双向导出剥离
  7. R4 cue 角色删除/provider 移除剥离
  8. R4 Rust 单元测试在场证据
- 45 项功能测试与其余扫描在基线全绿——精确说明 R4 缺口在生命周期纪律层而非语义层；非空测成立
- 说明：1、2 两项为 R3 断言随 R4 实现形态演进的必然结果（扫描套件与代码同版本演进），其余 6 项为 R4 新增覆盖

## 三、QA 复现场景覆盖矩阵（合成数据，未触真人人设）

| QA 要求 | 覆盖处 | 结果 |
| --- | --- | --- |
| G 有 Lin+Dot 配置，合并仅含 Lin 的同群备份 | Rust 单元测试 `retain_persona_configs_matches_only_still_present_members` + 离线生命周期镜像 | Lin 保留、Dot 缺席 |
| Lin 正文逐字节保留 | 两层断言（`linBody` 金丝雀） | 通过 |
| 重加 Dot 配置仍缺席（不复活） | Rust 单测 revived 断言 + 镜像 afterReadd | 通过 |
| 导入正文一律丢弃 | 入群前清空（R3）+ 过滤源为本地配置 | 通过 |
| 新群为空 | 镜像 freshFromBackup + enterprise/云同步新群清空扫描 | 通过 |
| 不影响其他群 | 镜像 otherGroup H 配置原样 | 通过 |

## 四、成员替换路径全树审计终表

| 路径 | 位置 | 纪律 | 状态 |
| --- | --- | --- | --- |
| 备份导入合并 | enterprise.rs:1085-1111 | 按来文成员过滤本地配置 | **R4 修复** |
| 备份导入新群 | enterprise.rs | 入群前清空（R3 已有） | 维持 |
| 编辑群成员 | group_chat.rs update_group_chat | 共享纯函数过滤+回滚保全 | R4 重构复用 |
| 外部成员删除 | group_chat.rs delete_external_agent | 全群剥离（R3 已有） | 维持 |
| 同步事件接收合并 | cloud_sync.rs:3075-3081 | 先过滤再落成员 | **R4 修复** |
| 同步事件新建群 | cloud_sync.rs:3118 | 整推前清空 | **R4 修复** |
| 同步事件发送载荷 | cloud_sync.rs:2571-2579 | 载荷剥离 | **R4 修复** |
| 同步包导入新群 | cloud_sync.rs merge_incoming_group_chats | 推送前清空 | **R4 修复** |
| 同步包导出（备份包） | cloud_sync.rs build_sync_bundle_payload | 导出剥离 | **R4 修复** |
| 非敏感团队快照导出 | cloud_sync.rs build_non_sensitive_payload | 导出剥离 | **R4 修复** |
| 同步包合并既有群 | cloud_sync.rs:458+ | 只增不删且从不采用来文配置——无生命周期缺口 | 确认无碍 |
| cue 角色删除 | auth_providers.rs:1901 区 | 与成员/分工/绑定同级剥离 | **R4 修复** |
| provider 移除 | notes_desktop_tools.rs:2829 区 | 同级剥离 | **R4 修复** |
| database 加载/测试构造 | database.rs:439/984/992 | 加载挂接/测试，无授权语义 | 确认无碍 |
| legacy 迁移 | storage.rs | 空配置（R3 已有） | 维持 |

## 五、约束遵守

- 未运行 cargo/tsc/vite；未安装依赖（esbuild 为既有二进制拷贝复用）；未触真实设备/生产/登录
- 合成夹具 only；未读取/提交真人人设资料；未建 worktree、未写共享索引（临时 index `/tmp/h08r4-index-*`）
- 仅快进 `prism1221/H08`；`prism1222/H08`（b1e5332）与 integration（960762f）未动
