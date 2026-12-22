# H08-R3 离线测试证据

代码提交：`b89001a732c77966cb9317d1dae1e204c3269ba4`（父 `6202484` = R2 终态，fast-forward）
环境：桌面 Local SWE-2.1 Max；未编译、未装依赖、未登录、未碰生产。

## 1. 构造审计（QA 定性问题的全覆盖证据）

`git grep 'GroupChatRecord {'` 全树扫描：5 个文件 22 处构造点，逐处定级修复——

| 位置 | 性质 | 处置 |
| --- | --- | --- |
| storage/database.rs:239 元数据头 | 持久化咽喉 | `persona_configs: group.persona_configs.clone()`——补空即每次重启清空授权，必须携带 |
| group_chat.rs:1086 新建群 | 生产初始化 | 空配置从零开始 |
| group_chat.rs update_group_chat | 成员变更 | 按 valid_members 剥离 + persist 回滚恢复（prev_persona_configs） |
| group_chat.rs delete_external_agent | 账号离系统 | 全群剥离 `c.member != removed_key` |
| enterprise.rs 备份导入 | 不可信数据 | 入群前 `incoming.persona_configs.clear()`；合并保留本地 `local_persona_configs`；`..incoming` 扩展显式覆盖 |
| storage.rs:4329 legacy 迁移 | 不可信数据 | 空配置 |
| group_chat.rs:6122/6316、tests.rs×12、database.rs 测试助手 | 测试构造 | 显式 `Vec::new()` 补齐 |

无空格变体/`::default()`/`..Default::default()` 隐藏构造：全树扫描为零。

## 2. 正向测试（对入库对象本身，经运行器端到端）

- `node tests/run-h08-offline.mjs`（删除预存 dist-teamv2.mjs → 仓内 esbuild 从当前源码重建 → 跑两套测试）
- 结果：**exit 0，tests 52 / pass 52 / fail 0**（45 项功能 + 7 项 R3 扫描）
- 正常运行器路径：`src-tauri/src/...`（无人工 `rust/` 前缀）；测试从仓根 `tests/` 直接定位
- dist 纪律验证：删除 dist 后直接 `node --test` exit 1（诚实失败，不静默用旧产物）；运行器重建后 exit 0

## 3. 负向对照

- 同一套 52 项测试跑 R2 基线 `6202484`：**exit 1，pass 46 / fail 6**
- 失败恰好为 6 项 R3 扫描；初始化扫描逐枚举报缺字段字面量（group_chat.rs:1086/6122/6316、tests.rs 各行——与 QA 指出行号一致）
- 45 项功能测试在基线上仍绿（R2 语义镜像原本就过）——精确说明本单缺口在构造/持久化层而非语义层

## 4. Rust roundtrip 测试（入库待解除编译约束后运行）

- `storage/database.rs::tests::persona_configs_survive_sqlite_restart`：
  含配置群 + 空配置群 save/drop/reopen——配置逐字节保留、成员消息拆分重挂不受影响、空配置不增生
- `session_manager/tests.rs::persona_config_save_conflict_revoke_and_reload_roundtrip`：
  非成员拒绝/保存逐字节/过期基准冲突不覆盖/正确基准编辑/撤销缺席/缺席撤销报错/SessionManager 重开逐字节保留

## 5. 类型核查（人工逐行，编译器缺席下的替代证据）

- `AccountKey` serde camelCase ↔ TS `{providerId, uuid}` 一致；tauri 命令 snake→camel 转换与既有命令同范式
- `update_group_persona_config` 五参顺序（group_id/member/persona_id/body/expected_body）前后端一致
- 两路径 `if let Some(cfg) = my_persona_config`（`Option<&GroupPersonaConfig>`）→ `cfg.persona_id`/`cfg.body.trim()` 类型正确
- 成员剥离闭包 `valid_members.contains(&c.member)` 与既有 member_roles/thread_bindings 剥离同型
- rustfmt stdin 解析：7 个改动/相关 rust 文件全部 exit 0（语法级，非编译）

## 6. 明确未做（不冒功）

- cargo check/test 未运行：E0063 类问题已按构造审计+扫描证据修复，但 Rust 类型/借用层最终裁决须待解除约束后机器编译
- update_group_chat 成员剥离逻辑因签名依赖 AppHandle 无法进 Rust 单元测试——覆盖形态为离线扫描生产证据 + 语义镜像；已在 H10 依赖中明示
- 未触碰真实设备/账号/生产；context_guard 未动
