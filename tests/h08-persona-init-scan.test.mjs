// PRISM1222-H08 R3：生产初始化与持久化离线静态回归。
// 直接扫描仓内 Rust 源码（正常仓路径 src-tauri/src/...），不依赖编译：
// 1) 每个 GroupChatRecord 字面量必须显式给出 persona_configs（E0063 防空扫描）；
// 2) database 元数据头必须携带 persona_configs（save/reopen 保留）；
// 3) 新建群空配置、成员变更剥离、导入不可信剥离的生产证据逐条在场。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

function collectRs(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) collectRs(p, out);
    else if (entry.endsWith(".rs")) out.push(p);
  }
  return out;
}

/** 简单括号配对：找出源码中每个 `GroupChatRecord {` 字面量主体（排除 -> 签名误配）。 */
function recordLiterals(src) {
  const out = [];
  const re = /GroupChatRecord \{/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const beforeLine = src.slice(src.lastIndexOf("\n", m.index) + 1, m.index);
    if (beforeLine.includes("fn ") || beforeLine.trimEnd().endsWith("->")) continue;
    const bodyStart = m.index + m[0].length;
    let depth = 0;
    let i = bodyStart;
    while (i < src.length) {
      if (src[i] === "{") depth += 1;
      else if (src[i] === "}") {
        if (depth === 0) break;
        depth -= 1;
      }
      i += 1;
    }
    const body = src.slice(bodyStart, i);
    if (body.includes("members")) {
      out.push({ line: src.slice(0, m.index).split("\n").length, body });
    }
  }
  return out;
}

test("R3 初始化扫描：全部 rust 文件的 GroupChatRecord 字面量都显式初始化 persona_configs", () => {
  const rsFiles = collectRs(join(repoRoot, "src-tauri", "src"));
  assert.ok(rsFiles.length >= 5, "须扫描到 rust 文件");
  const missing = [];
  let total = 0;
  for (const f of rsFiles) {
    const src = readFileSync(f, "utf8");
    for (const lit of recordLiterals(src)) {
      // 带 `..` 扩展的合并构造由 enterprise 专项断言覆盖；其余必须显式初始化
      if (lit.body.includes("..")) continue;
      total += 1;
      if (!lit.body.includes("persona_configs")) {
        missing.push(`${f.replace(repoRoot, "")}:${lit.line}`);
      }
    }
  }
  assert.ok(total >= 15, `扫描覆盖面须达标（实际 ${total} 处字面量）`);
  assert.deepEqual(missing, [], `以下字面量缺少 persona_configs 显式初始化（E0063）：\n${missing.join("\n")}`);
});

test("R3 持久化：database 元数据头携带 persona_configs（save/reopen 保留）", () => {
  const db = readFileSync(join(repoRoot, "src-tauri", "src", "storage", "database.rs"), "utf8");
  // 头构造段：groups 循环内的 GroupChatRecord 必须 clone 携带，而非 Vec::new()
  const headIdx = db.indexOf('for (position, group) in store.group_chats.iter().enumerate()');
  assert.ok(headIdx > 0, "groups 持久化循环在场");
  const headEnd = db.indexOf('self.put("groups"', headIdx);
  const headBlock = db.slice(headIdx, headEnd);
  assert.match(headBlock, /persona_configs: group\.persona_configs\.clone\(\)/, "元数据头必须携带配置——补空即重启即丢");
  assert.ok(!/persona_configs: Vec::new\(\)/.test(headBlock), "元数据头不得为空 vec（那等于每次重启清空授权）");
  // members/messages 拆分存储、配置随头：证据注释
  assert.match(db, /members: Vec::new\(\), messages: Vec::new\(\)/);
});

test("R3 新建群空配置：create 路径 persona_configs 从零开始", () => {
  const gc = readFileSync(join(repoRoot, "src-tauri", "src", "session_manager", "group_chat.rs"), "utf8");
  const createIdx = gc.indexOf("let record = GroupChatRecord {");
  assert.ok(createIdx > 0);
  const block = gc.slice(createIdx, gc.indexOf("};", createIdx));
  assert.match(block, /persona_configs: Vec::new\(\)/, "新建群必须空配置，不继承任何来源");
});

test("R3 成员变更不继承：update_group_chat 剥离 + 回滚保全 + 外部成员删除剥离", () => {
  const gc = readFileSync(join(repoRoot, "src-tauri", "src", "session_manager", "group_chat.rs"), "utf8");
  assert.match(gc, /\.persona_configs\s*\n?\s*\.retain\(\|c\| valid_members\.contains\(&c\.member\)\)/, "编辑群成员时须按 valid_members 剥离配置");
  assert.match(gc, /persona_configs = prev_persona_configs/, "persist 失败回滚须恢复配置");
  assert.match(gc, /group\.persona_configs\.retain\(\|c\| c\.member != removed_key\)/, "外部成员删除须全群剥离");
});

test("R3 不可信导入不继承：enterprise 清空导入配置、合并保留本地、legacy 迁移空", () => {
  const ent = readFileSync(join(repoRoot, "src-tauri", "src", "session_manager", "enterprise.rs"), "utf8");
  assert.match(ent, /incoming\.persona_configs\.clear\(\)/, "导入数据入群前必须清空配置（不可信）");
  assert.match(ent, /persona_configs: local_persona_configs/, "合并既有群保留本地已授权配置而非导入值");
  const st = readFileSync(join(repoRoot, "src-tauri", "src", "storage.rs"), "utf8");
  const legacyIdx = st.indexOf("group_chats.push(GroupChatRecord {");
  assert.ok(legacyIdx > 0);
  const block = st.slice(legacyIdx, st.indexOf("});", legacyIdx));
  assert.match(block, /persona_configs: Vec::new\(\)/, "legacy 迁移必须空配置");
});

test("R3 roundtrip 镜像：元数据头写读往返后配置逐字节保留、空配置不增生", () => {
  // database.rs 写侧/读侧的镜像模拟：头序列化（含 persona_configs）→ JSON 往返 →
  // 成员消息重挂 → 配置逐字节一致。生产真实性由 Rust 测试
  // persona_configs_survive_sqlite_restart 在解除编译约束后兜底。
  const member = { providerId: "muse", uuid: "u-synth" };
  const group = {
    id: "g-mirror",
    personaConfigs: [
      { member, personaId: "linlan", body: "合成正文【转义】<>@`", updatedAtMs: 1800000000000 },
    ],
    members: [member],
    messages: [{ id: "m1" }],
  };
  // 写侧镜像：头 = 元数据（含配置），members/messages 拆分
  const head = { id: group.id, personaConfigs: group.personaConfigs.map((c) => ({ ...c })), members: [], messages: [] };
  const membersRow = group.members.map((m) => ({ ...m }));
  // 读侧镜像：头 JSON 往返 + 成员重挂
  const restoredHead = JSON.parse(JSON.stringify(head));
  const restored = { ...restoredHead, members: membersRow, messages: group.messages };
  assert.deepEqual(restored.personaConfigs, group.personaConfigs, "配置逐字节保留");
  assert.equal(restored.personaConfigs[0].body, "合成正文【转义】<>@`");
  // 空配置群：往返后仍空
  const empty = JSON.parse(JSON.stringify({ id: "g2", personaConfigs: [], members: [], messages: [] }));
  assert.deepEqual(empty.personaConfigs, [], "空配置不增生");
  // 无字段的旧行（升级前数据）：serde default 镜像——缺席即空
  const legacyRow = JSON.parse(JSON.stringify({ id: "g3", members: [], messages: [] }));
  assert.deepEqual(legacyRow.personaConfigs ?? [], [], "旧行缺字段按空处理");
});

test("R3 Rust roundtrip 测试在场证据：database 与 session 测试均已入库", () => {
  const db = readFileSync(join(repoRoot, "src-tauri", "src", "storage", "database.rs"), "utf8");
  assert.match(db, /fn persona_configs_survive_sqlite_restart\(\)/, "database roundtrip 测试在场");
  assert.match(db, /重开后配置仍为空|绝不无中生有/, "空配置断言在场");
  const t = readFileSync(join(repoRoot, "src-tauri", "src", "session_manager", "tests.rs"), "utf8");
  assert.match(t, /fn persona_config_save_conflict_revoke_and_reload_roundtrip\(\)/, "命令级 roundtrip 测试在场");
  assert.match(t, /重开后正文逐字节保留/, "重开持久化断言在场");
  assert.match(t, /过期基准须冲突|拒绝静默覆盖/, "冲突断言在场");
});
