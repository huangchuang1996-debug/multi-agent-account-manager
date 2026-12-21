# PRISM1221-A08 离线测试证据

- 生成时间：2026-12-22 01:26 +0800
- 代码提交：`4115928a029519180334d6735f0cbec35c693c73`
- 修复前对照提交：`d311901dbaf056954b823074d0510bd491379ef7`（本分支领取回执提交，生产代码仍等同基线）
- 基线：`57724e85e7c7d9348a263fc75417d3055e38b9c7`（`prism1221/base`）
- 测试文件：`tests/prism-a08-dispatch-targets.test.mjs`
- 约束：只读既有 Git 对象并在内存/管道中执行离线测试；未 checkout、未写共享 index、未复制源码树、未构建、未安装、未访问真实设备、真实账号、验证码或生产网络。

## 结果摘要

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| 静态 Node 正向回归 | 通过，exit 0，`tests 3 / pass 3 / fail 0` | 覆盖成员号与目标云分离、全体/单次多选语义，以及 Rust 生产契约与集成点存在性 |
| 静态 Node 负向对照 | 按预期失败，exit 1，`pass 2 / fail 1` | 将同一最终测试注入修复前对象；失败点是旧 `prism_dispatch.rs` 缺少 `struct GroupTargeting` |
| Node 语法检查 | 通过，exit 0 | `node --check --input-type=module -` |
| `rustfmt` 语法解析 | 通过，三个 Rust 文件均 exit 0 | 只做解析/格式化发射检查，不是编译或类型检查 |
| Rust 编译型测试 | 未运行 | 原始约束明确禁止构建；已提交测试但不能冒充已执行 |
| 真实设备/生产网络 | 未触碰 | 本证据不代表实机验收 |

## 覆盖点

正向覆盖：

- `02 查云 04`：成员号为 `02`，目标云为 `04`；二者分别保存在 `member_numbers` 与 `target_clouds`，目标云不会被当作成员。
- `02 今天谁值班`：成员号独立解析，不依赖“查云”语境；普通无点名输入 `今天谁值班` 不产生成员号。
- `大家查云 02` / `各自 VM 查云 02`：解析为全体成员；群目标解析只保留有成员号的席位并按成员号去重，九席各一份，不因设备副本重复派发。
- `02、03 查云 04`：单次多选只由本轮文本决定；解析器无跨轮状态，下一轮 `查云 04` 不继承上一轮成员号。
- `02 用五店机查云 04`、`在 Mac 上查云 02`：设备字段与成员号、目标云分开保存；设备只在同号多执行端时用于消歧。
- `02 现在值班查云 04`：`现在` 内的“在”不会误作设备标记。
- 生产契约静态断言覆盖 `resolve_numbered_group_targets_locked`、未知成员号错误、设备歧义错误，以及三组 Rust 测试名。

负向覆盖：

- `查云 04`（未点名）不绑定成员；`04` 保持为目标云而非成员号。
- `02 查云 09` 中 `09` 不在合法七云编号 `01/02/03/04/05/10/11` 内，因此不会形成目标云绑定。
- 修复前对照对象在同一最终测试下失败，证明生产契约断言不是空测。

## 1. 静态 Node 正向回归

运行方式（在包含该提交的 Git 对象库中执行；不需要 checkout）：

```bash
export A08_SHA=4115928a029519180334d6735f0cbec35c693c73
git show "$A08_SHA:tests/prism-a08-dispatch-targets.test.mjs"   | PRISM_A08_COMMIT="$A08_SHA" node --input-type=module -
```

本次实际输出（Node `v26.7.0`）：

```text
✔ A08 mirror: member number and target cloud stay separate (1.265458ms)
✔ A08 mirror: everyone and one-shot multi-select (0.512792ms)
✔ A08 production contract is present in Rust group dispatch (0.253416ms)
ℹ tests 3
ℹ suites 0
ℹ pass 3
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 5.88225
positive_exit=0
```

## 2. 静态 Node 负向对照

运行方式同上，但把测试内的生产对象版本指向修复前提交：

```bash
export A08_FIXED=4115928a029519180334d6735f0cbec35c693c73
export A08_BEFORE=d311901dbaf056954b823074d0510bd491379ef7
git show "$A08_FIXED:tests/prism-a08-dispatch-targets.test.mjs"   | PRISM_A08_COMMIT="$A08_BEFORE" node --input-type=module -
```

本次实际输出摘要：

```text
✔ A08 mirror: member number and target cloud stay separate
✔ A08 mirror: everyone and one-shot multi-select
✖ A08 production contract is present in Rust group dispatch
ℹ tests 3
ℹ pass 2
ℹ fail 1
negative_control_exit=1
```

关键失败断言：

```text
AssertionError [ERR_ASSERTION]: The input did not match the regular expression /struct GroupTargeting/.
```

该失败是预期结果：修复前 `src-tauri/src/session_manager/prism_dispatch.rs` 只有活动状态、背景与岗位工具函数，没有 A08 目标解析契约。

## 3. Node 语法检查

运行方式：

```bash
export A08_SHA=4115928a029519180334d6735f0cbec35c693c73
git show "$A08_SHA:tests/prism-a08-dispatch-targets.test.mjs"   | node --check --input-type=module -
echo $?
```

本次实际输出：`node_check_exit=0`。

## 4. Rust 语法解析检查

运行方式：

```bash
export A08_SHA=4115928a029519180334d6735f0cbec35c693c73
for path in   src-tauri/src/session_manager/prism_dispatch.rs   src-tauri/src/session_manager/group_chat.rs   src-tauri/src/session_manager/tests.rs
do
  git show "$A08_SHA:$path" | rustfmt --edition 2021 --emit stdout >/dev/null
  echo "$path rustfmt_exit=$?"
done
```

本次实际输出（rustfmt `1.9.0-stable (31fca3adb2 2026-06-26)`）：

```text
src-tauri/src/session_manager/prism_dispatch.rs rustfmt_exit=0
src-tauri/src/session_manager/group_chat.rs rustfmt_exit=0
src-tauri/src/session_manager/tests.rs rustfmt_exit=0
```

注意：这只是语法解析与格式化发射检查；它不是 `rustc` 类型检查、不是构建、不是 `cargo test`。

## 5. 已提交但未在禁构建约束下执行的 Rust 测试

`src-tauri/src/session_manager/tests.rs` 新增：

- `cloud_targeting_routes_member_once_and_everyone_to_nine_seats`
- `cloud_targeting_uses_device_endpoint_without_confusing_target_cloud`

`src-tauri/src/session_manager/prism_dispatch.rs` 内新增：

- `group_targeting_separates_member_device_and_cloud`

这些测试包含九席各一份、目标云不作成员、同号多设备歧义/消歧、未知成员号、单次多选不跨轮留存、中文执行端和 `现在` 误触防护等断言。由于任务明确禁止构建，本次没有运行 `cargo test` 或 `rustc`，不能将其记为已通过编译型测试。
