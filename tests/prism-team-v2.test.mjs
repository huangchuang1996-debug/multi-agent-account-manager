// PRISM1222-H08 团队 V2 生效能力离线正反测试。
// 脱敏夹具：全部为虚构成员/账号/工单，不含真实账号资料或个人信息。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const mod = await import(join(here, "..", "dist-teamv2.mjs"));
const {
  TEAM_V2_POSITIONS,
  TEAM_V2_PERSONAS,
  TEAM_V2_HANDBOOK_MIRROR,
  TEAM_V2_SEEDED_ROLE_MIRROR,
  analyzeTeamV2Loading,
  validateMemberRoundtrip,
  planTeamV2Migration,
  buildMissingPersonaMembers,
  personaInjectionPlan,
  buildPersonaInjectionText,
  extractPersonaMarks,
  personaMark,
  dedupeDutyRoster,
  analyzePositionDoubleBooking,
  planEventPositionReviews,
  validateReviewCompletion,
  collectTeamV2Events,
  teamV2ReviewBoard,
  teamV2PanelModel,
  renderTeamV2Panel,
} = mod;

const NOW = 1_760_000_000_000;

function member(over) {
  return {
    id: "lead",
    name: "林岚",
    title: "部门总监",
    positionId: "director",
    avatarChar: "林",
    account: null,
    methodEnabled: true,
    createdAtMs: 1,
    updatedAtMs: 1,
    ...over,
  };
}

function snap(members, extra = {}) {
  return {
    prismMembers: members,
    teamPositions: [],
    accounts: [],
    workOrders: [],
    decisions: [],
    groupChats: [],
    ...extra,
  };
}

function seededRoster() {
  // 后端 default_prism_members 播种的十席（脱敏默认态）。
  const legacyTitles = {
    lead: "部门总监", audit: "独立主审", copy: "策略文案", social: "研究增长", red: "小红书编辑",
    visual: "视觉设计", film: "影视导演", edit: "剪辑声音", product: "产品体验", motion: "动效演示",
  };
  const positions = {
    lead: "director", audit: "reviewer", copy: "copy", social: "growth", red: "xhs",
    visual: "visual", film: "film", edit: "edit", product: "product", motion: "motion",
  };
  return TEAM_V2_SEEDED_ROLE_MIRROR.map((id) =>
    member({ id, name: id === "lead" ? "林岚" : `成员${id}`, title: legacyTitles[id] ?? "策略文案", positionId: positions[id] ?? "copy" }),
  );
}

// ---------- 一、加载核查 ----------

test("加载核查：默认播种下 Dot/Grok/商家经营为 missing-member，林岚已加载", () => {
  const reports = analyzeTeamV2Loading(seededRoster());
  const byId = Object.fromEntries(reports.map((r) => [r.persona.id, r]));
  assert.equal(byId["linlan"].status, "loaded");
  assert.equal(byId["strategy-dot"].status, "missing-member");
  assert.equal(byId["research-grok"].status, "missing-member");
  assert.equal(byId["merchant-ops"].status, "missing-member");
  assert.match(byId["strategy-dot"].detail, /播种不含/);
});

test("加载核查：06 代班纪律人设不参与成员库核查", () => {
  const reports = analyzeTeamV2Loading(seededRoster());
  assert.ok(!reports.some((r) => r.persona.id === "deputy-06"));
});

test("加载核查：用户自定义名称被识别为保留而非异常", () => {
  const roster = seededRoster().map((m) => (m.id === "lead" ? { ...m, name: "岚姐" } : m));
  const reports = analyzeTeamV2Loading(roster);
  const linlan = reports.find((r) => r.persona.id === "linlan");
  assert.equal(linlan.status, "loaded-custom-name");
  assert.match(linlan.detail, /岚姐/);
});

test("加载核查：岗位为空/不符报 position-broken，不错认其他岗位成员", () => {
  const roster = [
    ...seededRoster(),
    member({ id: "strategy-dot", name: "Dot", title: "跨项目统筹", positionId: "" }),
    member({ id: "custom-x", name: "研究助理", title: "研究", positionId: "growth" }),
  ];
  const reports = analyzeTeamV2Loading(roster);
  const dot = reports.find((r) => r.persona.id === "strategy-dot");
  assert.equal(dot.status, "position-broken");
  // 反例：custom-x 岗位是 growth，不得被错认为 research-grok 已加载
  const grok = reports.find((r) => r.persona.id === "research-grok");
  assert.equal(grok.status, "missing-member");
});

// ---------- 二、保存回读验证 ----------

test("保存回读：完整成员字段往返无损", () => {
  const m = member({ account: { providerId: "muse", uuid: "u-1" } });
  const result = validateMemberRoundtrip(m);
  assert.equal(result.ok, true);
  assert.deepEqual(result.lost, []);
  assert.deepEqual(result.changed, []);
});

test("保存回读：必填字段丢失被检出（反例）", () => {
  const broken = member({});
  delete broken.positionId;
  const result = validateMemberRoundtrip(broken);
  assert.equal(result.ok, false);
  assert.ok(result.lost.includes("positionId"));
});

// ---------- 三、迁移 ----------

test("迁移：林岚旧默认头衔部门总监无歧义对齐为运营总监，自定义名称不动", () => {
  const roster = seededRoster().map((m) => (m.id === "lead" ? { ...m, name: "用户改的名", title: "部门总监" } : m));
  const plan = planTeamV2Migration(roster, NOW);
  const retitle = plan.actions.find((a) => a.kind === "retitle" && a.memberId === "lead");
  assert.ok(retitle);
  assert.equal(retitle.to, "运营总监");
  const update = plan.updates.find((u) => u.id === "lead");
  assert.equal(update.title, "运营总监");
  assert.equal(update.name, "用户改的名");
});

test("迁移：自定义头衔保留且不自动改写", () => {
  const roster = seededRoster().map((m) => (m.id === "lead" ? { ...m, title: "总负责人" } : m));
  const plan = planTeamV2Migration(roster, NOW);
  const keep = plan.actions.find((a) => a.kind === "keep-custom" && a.memberId === "lead");
  assert.ok(keep);
  assert.ok(!plan.updates.some((u) => u.id === "lead"));
});

test("迁移：无映射旧头衔进 needs-decision 且绝不自动改（反例）", () => {
  const plan = planTeamV2Migration(seededRoster(), NOW);
  const copy = plan.actions.find((a) => a.memberId === "copy");
  assert.equal(copy.kind, "needs-decision");
  assert.ok(!plan.updates.some((u) => u.id === "copy"));
});

test("迁移：strategy-dot 空岗位修复为 director", () => {
  const roster = [...seededRoster(), member({ id: "strategy-dot", name: "Dot", title: "跨项目统筹与视觉创意", positionId: "" })];
  const plan = planTeamV2Migration(roster, NOW);
  const fix = plan.actions.find((a) => a.kind === "fix-position" && a.memberId === "strategy-dot");
  assert.ok(fix);
  assert.equal(fix.to, "director");
  assert.equal(plan.updates.find((u) => u.id === "strategy-dot").positionId, "director");
});

test("迁移：原成员对象不被改写（非破坏性）", () => {
  const roster = seededRoster();
  const before = JSON.stringify(roster);
  planTeamV2Migration(roster, NOW);
  assert.equal(JSON.stringify(roster), before);
});

test("补齐：缺失人设生成新成员记录，06 代班永不入库", () => {
  const missing = buildMissingPersonaMembers(seededRoster(), NOW);
  const ids = missing.map((m) => m.id).sort();
  assert.deepEqual(ids, ["merchant-ops", "research-grok", "strategy-dot"]);
  assert.ok(!ids.includes("deputy-06"));
  const dot = missing.find((m) => m.id === "strategy-dot");
  assert.equal(dot.positionId, "director");
  // 已存在时不重复生成（反例）
  const roster = [...seededRoster(), member({ id: "merchant-ops", positionId: "ops-executor" })];
  const again = buildMissingPersonaMembers(roster, NOW);
  assert.ok(!again.some((m) => m.id === "merchant-ops"));
});

// ---------- 四、注入去重与通道纪律 ----------

test("注入：未配置且通道允许 → inject，文本含去重标记与索引引用", () => {
  const [d] = personaInjectionPlan([{ personaId: "linlan", channel: "group", existingContext: "", methodEnabled: true }]);
  assert.equal(d.decision, "inject");
  const persona = TEAM_V2_PERSONAS.find((p) => p.id === "linlan");
  const text = buildPersonaInjectionText(persona);
  assert.match(text, /\[prism-persona:v1:linlan\]/);
  assert.match(text, /roleMethods\[lead\]/);
  assert.match(text, /运营总监/);
});

test("注入：上下文已含同 id 标记 → 原生已配不重复注入", () => {
  const ctx = `既有内容\n${personaMark("linlan")}\n其他`;
  const [d] = personaInjectionPlan([{ personaId: "linlan", channel: "group", existingContext: ctx, methodEnabled: true }]);
  assert.equal(d.decision, "skip-native-present");
});

test("注入：06 代班进主聊/群聊被阻断，仅专用旁聊放行", () => {
  const [main, group, side] = personaInjectionPlan([
    { personaId: "deputy-06", channel: "main", existingContext: "", methodEnabled: true },
    { personaId: "deputy-06", channel: "group", existingContext: "", methodEnabled: true },
    { personaId: "deputy-06", channel: "sidechat", existingContext: "", methodEnabled: true },
  ]);
  assert.equal(main.decision, "blocked-06-channel");
  assert.equal(group.decision, "blocked-06-channel");
  assert.equal(side.decision, "inject");
});

test("注入：方法关闭即暂停，不因事件自动重启", () => {
  const [d] = personaInjectionPlan([{ personaId: "linlan", channel: "group", existingContext: "", methodEnabled: false }]);
  assert.equal(d.decision, "skip-method-disabled");
  assert.match(d.reason, /暂停/);
});

test("注入：同计划重复人设只保留首个；未知人设拒绝", () => {
  const [a, b, c] = personaInjectionPlan([
    { personaId: "linlan", channel: "group", existingContext: "", methodEnabled: true },
    { personaId: "linlan", channel: "group", existingContext: "", methodEnabled: true },
    { personaId: "ghost", channel: "group", existingContext: "", methodEnabled: true },
  ]);
  assert.equal(a.decision, "inject");
  assert.equal(b.decision, "skip-duplicate-in-plan");
  assert.equal(c.decision, "blocked-unknown-persona");
});

test("注入标记提取： malformed 标记不算数（反例）", () => {
  assert.deepEqual(extractPersonaMarks("[prism-persona:v1:linlan]"), ["linlan"]);
  assert.deepEqual(extractPersonaMarks("[prism-persona:v2:linlan]"), []);
  assert.deepEqual(extractPersonaMarks("prism-persona:v1:linlan 无括号"), []);
});

// ---------- 五、排班去重 ----------

function duty(id, pos, start, end, account = "muse/u-1") {
  return { dutyId: id, positionId: pos, accountKey: account, windowStartMs: start, windowEndMs: end, source: "t" };
}

test("排班去重：同岗同窗重叠只保留一班，绑定账号优先", () => {
  const { canonical, duplicates } = dedupeDutyRoster([
    duty("d1", "ops-executor", 0, 100, ""),
    duty("d2", "ops-executor", 50, 150, "muse/u-2"),
  ]);
  assert.equal(canonical.length, 1);
  assert.equal(canonical[0].dutyId, "d2");
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].entry.dutyId, "d1");
});

test("排班去重：同岗不重叠合法保留；跨岗同窗不冲突（反例）", () => {
  const { canonical, duplicates } = dedupeDutyRoster([
    duty("d1", "ops-executor", 0, 100),
    duty("d2", "ops-executor", 100, 200),
    duty("d3", "reviewer", 0, 100),
  ]);
  assert.equal(canonical.length, 3);
  assert.equal(duplicates.length, 0);
});

test("占班分析：同岗双绑定成员报重复，未绑定占位不算冲突", () => {
  const roster = [
    member({ id: "ops-a", positionId: "ops-executor", account: { providerId: "muse", uuid: "u-1" } }),
    member({ id: "ops-b", positionId: "ops-executor", account: { providerId: "muse", uuid: "u-2" } }),
    member({ id: "ops-c", positionId: "ops-executor", account: null }),
    member({ id: "copy-x", positionId: "copy", account: null }),
  ];
  const issues = analyzePositionDoubleBooking(roster);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].positionId, "ops-executor");
  assert.equal(issues[0].duplicates.length, 1);
  // 反例：去掉 ops-b 后无冲突
  const clean = analyzePositionDoubleBooking(roster.filter((m) => m.id !== "ops-b"));
  assert.equal(clean.length, 0);
});

// ---------- 六、事件复盘与证据纪律 ----------

function workorder(over) {
  return {
    id: "wo-1", dedupeKey: "dk", title: "t", content: "", sourceKind: "group", groupId: "g",
    account: null, status: "done", workflowMode: null, rootMsgId: null, lastError: null,
    position: "copy", orderType: null, createdAtMs: NOW - 1000, updatedAtMs: NOW - 1000,
    ...over,
  };
}

test("事件归集：30 天内 done 且带岗位的工单生成事件；缺岗位不猜", () => {
  const events = collectTeamV2Events(snap([], {
    workOrders: [
      workorder({ id: "wo-a" }),
      workorder({ id: "wo-b", position: "" }),
      workorder({ id: "wo-c", position: null }),
      workorder({ id: "wo-d", status: "in_progress" }),
      workorder({ id: "wo-e", updatedAtMs: NOW - 31 * 24 * 3600 * 1000 }),
    ],
  }), NOW);
  const ids = events.map((e) => e.eventKey);
  assert.deepEqual(ids, ["wo:wo-a"]);
});

test("事件复盘：同事件同岗位去重，暂停不自动重启，已完成不重开", () => {
  const events = [
    { kind: "workorder-done", eventKey: "wo:1", positionId: "copy", atMs: NOW, label: "a" },
    { kind: "workorder-done", eventKey: "wo:1", positionId: "copy", atMs: NOW, label: "a 重复" },
    { kind: "workorder-done", eventKey: "wo:2", positionId: "copy", atMs: NOW, label: "b" },
    { kind: "workorder-done", eventKey: "wo:3", positionId: "copy", atMs: NOW, label: "c" },
  ];
  const existing = [
    { reviewKey: "rev:copy:wo:2", positionId: "copy", eventKey: "wo:2", kind: "workorder-done", label: "b", status: "paused", createdAtMs: NOW - 10, evidenceRefs: [] },
    { reviewKey: "rev:copy:wo:3", positionId: "copy", eventKey: "wo:3", kind: "workorder-done", label: "c", status: "completed", createdAtMs: NOW - 10, evidenceRefs: ["e"] },
  ];
  const plan = planEventPositionReviews(events, existing, NOW);
  assert.equal(plan.created.length, 1);
  assert.equal(plan.created[0].eventKey, "wo:1");
  assert.ok(plan.skippedDuplicate.includes("rev:copy:wo:1")); // 同计划第二件按重复去重
  assert.deepEqual(plan.skippedPaused, ["rev:copy:wo:2"]);
  assert.ok(plan.skippedDuplicate.includes("rev:copy:wo:3"));
});

test("复盘结项：无证据不报完成，空证据与暂停结项都拒绝", () => {
  const review = { reviewKey: "r", positionId: "copy", eventKey: "wo:1", kind: "workorder-done", label: "x", status: "pending", createdAtMs: NOW, evidenceRefs: [] };
  assert.equal(validateReviewCompletion(review, []).ok, false);
  assert.equal(validateReviewCompletion(review, ["  "]).ok, false);
  assert.equal(validateReviewCompletion({ ...review, status: "paused" }, ["evidence-1"]).ok, false);
  assert.equal(validateReviewCompletion(review, ["evidence-1"]).ok, true);
});

test("复盘板：决策 reviewing 带证据 → evidence-ready；工单事件无证据 → needs-evidence", () => {
  const state = snap([], {
    workOrders: [workorder({ id: "wo-a" })],
    decisions: [{
      id: "d-1",
      cycle: {
        phase: "reviewing", evidence: "sample_checked", reviewId: "reply-9", updatedMs: NOW - 500,
        plan: { groupId: "g", executor: null, reviewer: null, metric: "核销率", hours: 24 },
      },
    }],
  });
  const board = teamV2ReviewBoard(state, NOW);
  const wo = board.find((b) => b.review.eventKey === "wo:wo-a");
  const dec = board.find((b) => b.review.eventKey === "dec:d-1");
  assert.equal(wo.evidenceState, "needs-evidence");
  assert.equal(dec.evidenceState, "evidence-ready");
  // 反例：phase 不是 reviewing 的决策不触发
  const quiet = teamV2ReviewBoard(snap([], { decisions: [{ id: "d-2", cycle: { phase: "executing", updatedMs: NOW, plan: {} } }] }), NOW);
  assert.equal(quiet.length, 0);
});

// ---------- 七、契约镜像 ----------

test("契约镜像：手册段落与播种角色同基线实际文件一致", () => {
  const sections = readFileSync(join(here, "fixtures/prism1222-h08/agents-md-sections.txt"), "utf8").trim().split("\n").map((s) => s.trim()).filter(Boolean);
  assert.deepEqual([...TEAM_V2_HANDBOOK_MIRROR].sort(), [...sections].sort());
  const roles = readFileSync(join(here, "fixtures/prism1222-h08/role-defs-ids.txt"), "utf8").trim().split("\n").map((s) => s.trim()).filter(Boolean);
  assert.deepEqual([...TEAM_V2_SEEDED_ROLE_MIRROR].sort(), [...roles].sort());
  // 每个成员库人设（非 06 纪律）必须有对应手册段落，否则注入无身份口径
  for (const p of TEAM_V2_PERSONAS) {
    if (p.id === "deputy-06") continue;
    assert.ok(TEAM_V2_HANDBOOK_MIRROR.includes(p.memberRoleId), `${p.memberRoleId} 缺手册段落`);
  }
});

test("名册：V2 十二岗齐备且权限映射落既有岗位", () => {
  assert.equal(TEAM_V2_POSITIONS.length, 12);
  const known = new Set(["director", "reviewer", "copy", "growth", "xhs", "visual", "film", "edit", "product", "ops-executor", "motion", ""]);
  for (const p of TEAM_V2_POSITIONS) {
    assert.ok(known.has(p.permissionPosition), `${p.id} 映射未知岗位 ${p.permissionPosition}`);
    assert.ok(p.duties.length > 0);
  }
});

// ---------- 八、面板渲染 ----------

test("面板：缺失/异常可见，动作按钮仅 canWrite 出现，HTML 被转义", () => {
  const state = snap(seededRoster());
  const html = renderTeamV2Panel(state, seededRoster(), true, NOW);
  assert.match(html, /团队 V2 岗位生效状态/);
  assert.match(html, /补齐缺失人设成员（3）/);
  assert.match(html, /成员库缺失/);
  const readonly = renderTeamV2Panel(state, seededRoster(), false, NOW);
  assert.ok(!readonly.includes("data-pr-teamv2-seed"));
  // XSS 反例：自定义名称含标签必须转义
  const evil = snap(seededRoster().map((m) => (m.id === "lead" ? { ...m, name: '<img src=x onerror=alert(1)>' } : m)));
  const safe = renderTeamV2Panel(evil, evil.prismMembers, true, NOW);
  assert.ok(!safe.includes("<img src=x"));
});

test("面板模型：排班重复与复盘统计进入汇总", () => {
  const roster = [
    ...seededRoster(),
    member({ id: "ops-a", positionId: "ops-executor", account: { providerId: "muse", uuid: "u-1" } }),
    member({ id: "ops-b", positionId: "ops-executor", account: { providerId: "muse", uuid: "u-2" } }),
  ];
  const model = teamV2PanelModel(snap(roster, { workOrders: [workorder({ id: "wo-z" })] }), roster, NOW);
  assert.equal(model.dutyDuplicates, 1);
  assert.equal(model.pendingReviews, 1);
  assert.equal(model.seedableCount, 3);
  assert.ok(model.repairableCount >= 1);
});

// ---------- 九、接线契约（prism-ui.ts 真实调用点） ----------

test("接线：prism-ui.ts 引入模块、成员区渲染面板、两个动作均有 handler", () => {
  const ui = readFileSync(join(here, "..", "src", "prism-ui.ts"), "utf8");
  assert.match(ui, /import \{ renderTeamV2Panel, buildMissingPersonaMembers, planTeamV2Migration, validateMemberRoundtrip \} from "\.\/prism-team-v2";/);
  assert.match(ui, /\$\{renderTeamV2Panel\(state, effectivePrismMembers\(state\), perms\.canWrite\)\}/);
  assert.match(ui, /\[data-pr-teamv2-seed\]"/);
  assert.match(ui, /\[data-pr-teamv2-repair\]"/);
  // 面板紧跟成员编辑表单渲染行之后（发起对话页成员区，成员网格之上）
  assert.ok(
    ui.includes('renderMemberEditForm(state) : ""}\n    ${renderTeamV2Panel(state, effectivePrismMembers(state), perms.canWrite)}'),
    "面板须紧跟成员编辑表单渲染行",
  );
  // 保存路径复用既有 save_prism_member，且落库前过回读验证
  const seedBlock = ui.slice(ui.indexOf("[data-pr-teamv2-seed]"));
  assert.match(seedBlock, /validateMemberRoundtrip\(m\)/);
  assert.match(seedBlock, /save_prism_member/);
  assert.match(seedBlock, /回读一致/);
  // 兜底态保护：成员库为空时须先把兜底成员落库，否则默认十席会消失
  assert.match(seedBlock, /!state\.prismMembers\?\.length/);
  assert.match(seedBlock, /effectivePrismMembers\(state\)/);
});

test("接线：模块文件存在且面板状态行覆盖 06 纪律说明（反例：无孤儿 helper）", () => {
  const mod2 = readFileSync(join(here, "..", "src", "prism-team-v2.ts"), "utf8");
  assert.match(mod2, /仅专用旁聊/);
  // 模块内每个导出能力都至少被一个测试或接线消费（抽查关键导出存在）
  for (const name of ["analyzeTeamV2Loading", "validateMemberRoundtrip", "planTeamV2Migration", "personaInjectionPlan", "dedupeDutyRoster", "planEventPositionReviews", "validateReviewCompletion", "renderTeamV2Panel"]) {
    assert.match(mod2, new RegExp(`export (function|const) ${name}`), `${name} 须为导出能力`);
  }
});

test("接线：prism-team.ts 群成员变更漏斗经 composeGroupPersonaContext 注入人设", () => {
  const team = readFileSync(join(here, "..", "src", "prism-team.ts"), "utf8");
  assert.match(team, /import \{ composeGroupPersonaContext \} from "\.\/prism-team-v2";/);
  assert.match(team, /composeGroupPersonaContext\(baseContext, personaBindings, groupId\)/);
  assert.match(team, /sharedContext: composed\.context/);
  // 原始上下文表达式必须保留（不静默吞掉用户已有上下文）
  assert.match(team, /baseContext = opts\.sharedContext\?\? after\.sharedContext\?\? ""/);
});

test("合成：绑定人设席位写入上下文一次，临时招募与方法暂停不注入", () => {
  const { composeGroupPersonaContext } = mod;
  const first = composeGroupPersonaContext("既有上下文", [
    { roleId: "lead", methodEnabled: true },
    { roleId: "strategy-dot", methodEnabled: true },
    { roleId: "merchant-ops", methodEnabled: false },
    { roleId: "research-grok", methodEnabled: true, temporary: true },
  ], "g-1");
  assert.deepEqual(first.injected.sort(), ["linlan", "strategy-dot"]);
  assert.match(first.context, /既有上下文/);
  assert.match(first.context, /\[prism-persona:v1:linlan\]/);
  assert.match(first.context, /\[prism-persona:v1:strategy-dot\]/);
  assert.ok(!first.context.includes("[prism-persona:v1:merchant-ops]"));
  assert.ok(!first.context.includes("[prism-persona:v1:research-grok]"));
  assert.equal(first.decisions.find((d) => d.personaId === "merchant-ops").decision, "skip-method-disabled");
  assert.equal(first.decisions.find((d) => d.personaId === "research-grok").decision, "skip-temporary-recruit");
  // 反例：已注入的上下文再次合成不重复追加
  const second = composeGroupPersonaContext(first.context, [{ roleId: "lead", methodEnabled: true }], "g-1");
  assert.equal(second.injected.length, 0);
  assert.equal(second.decisions[0].decision, "skip-native-present");
  const count = (second.context.match(/\[prism-persona:v1:linlan\]/g) ?? []).length;
  assert.equal(count, 1);
});
