# PRISM1221-A01 离线测试证据

- 生成时间：2026-12-22 01:20 +0800
- 代码提交：`396473b7dfdfd2164f64a8113dd9980a87f04903`
- 基线：`57724e85e7c7d9348a263fc75417d3055e38b9c7`
- 测试文件：`tests/prism1221-a01-group-desktop-route.test.mjs`
- 约束：只读既有 Git 对象并在内存中注入测试；未 checkout、未复制源码树、未构建、未安装、未访问真实设备或生产网络。

## 结果摘要

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| 静态 Node 正向回归 | 通过，exit 0，3/3 pass | 校验路由四分类、`desktop_section` 门控、并行/普通两个消费点、VM 与歧义目标负向断言 |
| 静态 Node 负向对照 | 按预期失败，exit 1，0/3 pass | 用当前测试注入修复前 `667a181c77a2ce86b0c077be9576737fe3e639c2` 的旧 `group_chat.rs`；证明断言不是空测 |
| `rustfmt` 语法解析 | 通过，exit 0 | 只做解析/格式化发射检查，不是编译或类型检查 |
| Rust 编译型测试 | 未运行 | 原始约束明确禁止构建；相关测试已提交但不能冒充已执行 |
| 真实设备/生产网络 | 未触碰 | 本证据不代表实机验收 |

## 覆盖点

正向覆盖：

- `Discussion`：普通问答“今天谁值班”不进入桌面路由。
- `OwnVm`：“各自 VM 查云 02”和“用本席 VM 查云 02”归为成员/本席 VM。
- `SpecifiedDevice`：显式主机名、平台或编号设备（例如“用五店机查云 02”“在 Mac 上打开云 02”“用 02 号电脑查云 02”）才允许进入桌面协议入口。
- `NeedsClarification`：未指明设备的云/桌面动作（例如“查一下云 02”“打开桌面上的文件”）只给澄清提示。
- 并行分支 `if let Some(ref ds) = desktop_section` 与普通分支 `if let Some(ds) = desktop_section` 都消费同一个已门控入口。

负向覆盖：

- 普通问答在最小上下文中的完整提示词仍为正文本身。
- 成员/本席 VM 不拼入 `[电脑控制协议]`、不拼入 `diehao-desktop`，也不会因为仅本机 Mac 可用而被替换到 Mac。
- 歧义目标不拼入桌面协议，不出现自动选择唯一本机/Mac 的 `target_count == 1` 回落。
- 修复前旧对象 `667a181` 在当前测试下失败，失败点包括缺少“本席 VM”向量、仍存在 `target_count == 1` 回落、缺少新增 VM 负向断言。

## 1. 静态 Node 正向回归

运行方式（只读 Git 对象，内存 data URL 导入测试）：

```bash
export MAAM_REPO=/path/to/multi-agent-account-manager
export A01_SHA=396473b7dfdfd2164f64a8113dd9980a87f04903
node --input-type=module - <<'EOF'
import {execFileSync} from 'node:child_process';
const repo=process.env.MAAM_REPO;
const sha=process.env.A01_SHA;
const show=(path)=>execFileSync('git',['-C',repo,'show',`${sha}:${path}`],{encoding:'utf8',maxBuffer:64*1024*1024});
globalThis.__PRISM_A01_SOURCES__={
  'src-tauri/src/session_manager/group_chat.rs':show('src-tauri/src/session_manager/group_chat.rs'),
};
const testSource=show('tests/prism1221-a01-group-desktop-route.test.mjs');
await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(testSource)}`);
EOF
```

本次实际输出摘要（Node `v26.7.0`）：

```text
✔ PRISM1221-A01 正向：路由意图覆盖讨论、本人 VM、指定设备、待澄清
✔ PRISM1221-A01 正向：desktop_section 仅让指定设备进入桌面协议
✔ PRISM1221-A01 负向：普通问答和成员 VM 不拼入桌面协议
ℹ tests 3
ℹ pass 3
ℹ fail 0
ℹ duration_ms 4.991
positive_exit=0
```

## 2. 静态 Node 负向对照

运行方式同上，但注入修复前对象：

```text
fixedSha=396473b7dfdfd2164f64a8113dd9980a87f04903
oldSha=667a181c77a2ce86b0c077be9576737fe3e639c2
groupChat <- oldSha:src-tauri/src/session_manager/group_chat.rs
testSource <- fixedSha:tests/prism1221-a01-group-desktop-route.test.mjs
```

本次实际输出摘要：

```text
✖ PRISM1221-A01 正向：路由意图覆盖讨论、本人 VM、指定设备、待澄清
✖ PRISM1221-A01 正向：desktop_section 仅让指定设备进入桌面协议
✖ PRISM1221-A01 负向：普通问答和成员 VM 不拼入桌面协议
ℹ tests 3
ℹ pass 0
ℹ fail 3
negative_control_exit=1
```

关键失败断言包括：

```text
missing Rust regression vector: classify_group_desktop_route_intent("用本席 VM 查云 02"
ambiguous targets must not fall back to a sole local Mac
missing regression assertion/mode: assert!(!full.contains("[电脑控制协议]"));
```

该失败是预期结果，用于证明当前静态测试能识别 QA 指出的旧缺陷。

## 3. Rust 语法解析检查

运行方式：

```bash
export MAAM_REPO=/path/to/multi-agent-account-manager
export A01_SHA=396473b7dfdfd2164f64a8113dd9980a87f04903
set -o pipefail
git -C "$MAAM_REPO" show "$A01_SHA:src-tauri/src/session_manager/group_chat.rs" \
  | rustfmt --edition 2021 --emit stdout >/dev/null
echo $?
```

本次实际输出：`0`（rustfmt `1.9.0-stable (31fca3adb2 2026-06-26)`）。

注意：这只是语法解析与格式化发射检查；它不是 `rustc` 类型检查、不是构建、不是 `cargo test`。

## 4. 已提交但未在禁构建约束下执行的 Rust 测试

`src-tauri/src/session_manager/group_chat.rs` 内新增 `#[cfg(test)] mod group_desktop_route_tests`：

- `desktop_route_intent_distinguishes_discussion_own_vm_device_and_clarification`
- `turn_prompt_gates_desktop_section_by_route_intent`（`#[cfg(desktop)]`）

这些测试包含普通讨论、本人/本席 VM、显式设备、云目标待澄清、歧义桌面目标不得回落 Mac，以及 `Parallel`/`Review` 两个分支的断言。由于任务明确禁止构建，本次没有运行 `cargo test` 或 `rustc`，不能将其记为已通过编译型测试。
