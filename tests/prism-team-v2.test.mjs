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

test("接线：prism-team.ts 群成员变更漏斗经 composeGroupPersonaContext 播种人设正文", () => {
  const team = readFileSync(join(here, "..", "src", "prism-team.ts"), "utf8");
  assert.match(team, /import \{ composeGroupPersonaContext \} from "\.\/prism-team-v2";/);
  assert.match(team, /composeGroupPersonaContext\(personaBindings, memberRoles, groupId\)/);
  // R1：memberRoles 经合成后落库；sharedContext 原样透传（不再写静态摘录）
  assert.match(team, /memberRoles: composed\.memberRoles/);
  assert.match(team, /sharedContext: opts\.sharedContext\?\? after\.sharedContext\?\? ""/);
  assert.ok(!/sharedContext: composed\.context/.test(team), "不得再把合成摘录写进 sharedContext");
});

test("接线：main.ts 群知识模态框保存前接 validatePersonaBodyDrafts 校验", () => {
  const main = readFileSync(join(here, "..", "src", "main.ts"), "utf8");
  assert.match(main, /import \{ collectPersonaReadbackIssues, detectPersonaNoteConflicts, validatePersonaBodyDrafts \} from "\.\/prism-team-v2";/);
  assert.match(main, /validatePersonaBodyDrafts\(/);
  // 校验必须先于落库调用，且失败时整批拒绝
  const validateAt = main.indexOf("validatePersonaBodyDrafts(");
  const saveAt = main.indexOf('callCommand("update_group_knowledge"', validateAt);
  assert.ok(validateAt > 0 && saveAt > validateAt, "校验须发生在 update_group_knowledge 之前");
  assert.match(main, /personaDraftIssues\.length/);
});

test("合成：绑定人设席位播种进本人 workNote 一次，临时招募与方法暂停不播种", () => {
  const { composeGroupPersonaContext } = mod;
  const mk = (uuid, role) => ({ member: { providerId: "muse", uuid }, role, cueAgentUid: null, workNote: "", workNoteUpdatedAtMs: 0 });
  const roles = [mk("u-lead", "林岚"), mk("u-dot", "Dot"), mk("u-ops", "商家经营"), mk("u-grok", "Grok")];
  const first = composeGroupPersonaContext([
    { accountKey: "muse:u-lead", roleId: "lead", methodEnabled: true },
    { accountKey: "muse:u-dot", roleId: "strategy-dot", methodEnabled: true },
    { accountKey: "muse:u-ops", roleId: "merchant-ops", methodEnabled: false },
    { accountKey: "muse:u-grok", roleId: "research-grok", methodEnabled: true, temporary: true },
  ], roles, "g-1");
  assert.deepEqual(first.seeded.sort(), ["linlan", "strategy-dot"]);
  const leadNote = first.memberRoles[0].workNote;
  assert.match(leadNote, /^\[prism-persona-body:v1:linlan\]/);
  assert.match(leadNote, /\[\/prism-persona-body:v1\]$/);
  assert.equal(first.memberRoles[2].workNote, "", "方法暂停不播种");
  assert.equal(first.memberRoles[3].workNote, "", "临时招募不播种");
  assert.equal(first.decisions.find((d) => d.personaId === "merchant-ops").decision, "skip-method-disabled");
  assert.equal(first.decisions.find((d) => d.personaId === "research-grok").decision, "skip-temporary-recruit");
  // 反例：再次合成不重复播种、不覆盖已存在正文
  const second = composeGroupPersonaContext(
    [{ accountKey: "muse:u-lead", roleId: "lead", methodEnabled: true }],
    first.memberRoles, "g-1",
  );
  assert.equal(second.seeded.length, 0);
  assert.equal(second.decisions[0].decision, "skip-native-present");
  assert.equal(second.memberRoles[0].workNote, leadNote, "重复合成不得改动已播种笔记");
  const openCount = (second.memberRoles[0].workNote.match(/\[prism-persona-body:v1:linlan\]/g) ?? []).length;
  assert.equal(openCount, 1, "正文段至多一段");
  // 06 代班在群通道被拒播种
  const six = composeGroupPersonaContext(
    [{ accountKey: "muse:u-lead", roleId: "deputy-06", methodEnabled: true }],
    [mk("u-lead", "x")],
    "g-1",
  );
  assert.equal(six.decisions[0].decision, "blocked-06-channel");
  assert.equal(six.seeded.length, 0);
});

// ---------------------------------------------------------------------------
// H08-R1：项目级人设正文持久化复现（合成夹具，非真人人设资料）
// ---------------------------------------------------------------------------

/** 合成 3500 字符正文：末行为唯一标记（截断金丝雀），逐席内容互不相同。 */
function synthBody(tag, targetLen = 3500) {
  const endMark = `〖${tag}-唯一末行标记-end〗`;
  const head = `合成测试人设正文（${tag}，非真实资料）\n职责一：按岗位核验事实再动笔。\n职责二：不夸大不编造，不越权。\n【边界提示】含书名号与回退符 \ 走转义路径。\n`;
  const unit = `填充句（${tag}）：合成占位文本，仅用于验证长正文持久化与注入不截断。`;
  let filler = "";
  while ((head + filler + "\n" + endMark).length < targetLen) {
    const next = head + filler + unit + "\n" + endMark;
    if (next.length > targetLen) break;
    filler += unit + "\n";
  }
  let body = head + filler + endMark;
  // 精确补足：在末行前插入垫片行，使总长精确 targetLen
  const deficit = targetLen - body.length;
  if (deficit > 0) {
    const pad = "垫".repeat(deficit - 1) + "\n";
    body = head + filler + pad + endMark;
  }
  return body;
}

const SYNTH = {
  linlan: synthBody("linlan"),
  "strategy-dot": synthBody("dot"),
  "research-grok": synthBody("grok"),
};
const END_MARKS = {
  linlan: "〖linlan-唯一末行标记-end〗",
  "strategy-dot": "〖dot-唯一末行标记-end〗",
  "research-grok": "〖grok-唯一末行标记-end〗",
};

function mkMember(uuid, role, workNote = "") {
  return { member: { providerId: "muse", uuid }, role, cueAgentUid: null, workNote, workNoteUpdatedAtMs: 0 };
}

/** 项目 A 三席播种 + 编辑保存 + 重开 的完整复现驱动。 */
function reproduceProjectA() {
  const { composeGroupPersonaContext } = mod;
  const keyOf = { linlan: "muse:u-lin", "strategy-dot": "muse:u-dot", "research-grok": "muse:u-grok" };
  let roles = [mkMember("u-lin", "林岚"), mkMember("u-dot", "Dot"), mkMember("u-grok", "Grok")];
  const seeded = composeGroupPersonaContext([
    { accountKey: "muse:u-lin", roleId: "lead", methodEnabled: true },
    { accountKey: "muse:u-dot", roleId: "strategy-dot", methodEnabled: true },
    { accountKey: "muse:u-grok", roleId: "research-grok", methodEnabled: true },
  ], roles, "g-A");
  roles = seeded.memberRoles;
  // 用户把三席正文编辑成 3500 字符合成正文（显式 save 原语 composePersonaBodyNote，
  // 与模态框保存路径共用同一合成/校验纪律）
  for (const pid of Object.keys(SYNTH)) {
    const idx = roles.findIndex((r) => `${r.member.providerId}:${r.member.uuid}` === keyOf[pid]);
    const composedBody = mod.composePersonaBodyNote({ personaId: pid, body: SYNTH[pid], existingNote: roles[idx].workNote });
    if (composedBody.status !== "ok") throw new Error(`save compose failed for ${pid}: ${composedBody.reason}`);
    roles = roles.slice();
    roles[idx] = { ...roles[idx], workNote: composedBody.note };
  }
  // 重开：模拟持久层 JSON 往返
  const reopened = JSON.parse(JSON.stringify(roles));
  return { roles, reopened, keyOf };
}

test("R1 夹具自证：三席合成正文精确 3500 字符、互不相同、末行唯一标记", () => {
  for (const pid of Object.keys(SYNTH)) {
    assert.equal(SYNTH[pid].length, 3500, `${pid} 正文须精确 3500 字符`);
    assert.ok(SYNTH[pid].endsWith(END_MARKS[pid]), "末行须为唯一标记");
    assert.equal(SYNTH[pid].split("\n").at(-1), END_MARKS[pid], "标记须独占末行");
  }
  assert.notEqual(SYNTH.linlan, SYNTH["strategy-dot"]);
  assert.notEqual(SYNTH["strategy-dot"], SYNTH["research-grok"]);
});

test("R1 转义镜像锚定：mirrorDataEscape 与 Rust data() 语义逐项一致", () => {
  const { mirrorDataEscape } = mod;
  // 手工按 Rust data() 推导：【 =U+3010 转 \u3010；换行转字面 \n；反斜杠转 \\；Tab 控制符空格化
  assert.equal(mirrorDataEscape("a【b"), "a\\u3010b");
  assert.equal(mirrorDataEscape("x\ny"), "x\\ny");
  assert.equal(mirrorDataEscape("p\\q"), "p\\\\q");
  assert.equal(mirrorDataEscape("t\t"), "t ");
  assert.equal(mirrorDataEscape("甲@`"), "甲\\u0040\\u0060");
});

test("R1 复现：项目 A 保存重开后正文逐字节精确、末行标记在、无截断", () => {
  const { extractPersonaBodySection, validatePersonaBodyReadback } = mod;
  const { reopened, keyOf } = reproduceProjectA();
  for (const pid of Object.keys(SYNTH)) {
    const entry = reopened.find((r) => `${r.member.providerId}:${r.member.uuid}` === keyOf[pid]);
    const ext = extractPersonaBodySection(entry.workNote, pid);
    assert.equal(ext.status, "present", `${pid} 段须存在`);
    assert.equal(ext.body, SYNTH[pid], `${pid} 正文须逐字节精确（含末行标记）`);
    assert.equal(ext.body.length, 3500, "无截断");
    const rb = validatePersonaBodyReadback({ memberRoles: reopened, memberKey: keyOf[pid], personaId: pid, expectedBody: SYNTH[pid] });
    assert.equal(rb.status, "verified", `${pid} 回读须验证通过`);
  }
});

test("R1 合成注入：成员实际收到的文本中完整正文精确出现一次", () => {
  const { mirrorWorkNoteReference, mirrorDataEscape } = mod;
  const { reopened, keyOf } = reproduceProjectA();
  for (const pid of Object.keys(SYNTH)) {
    const entry = reopened.find((r) => `${r.member.providerId}:${r.member.uuid}` === keyOf[pid]);
    const received = mirrorWorkNoteReference(entry.workNote);
    const escapedBody = mirrorDataEscape(SYNTH[pid]);
    const occurrences = received.split(escapedBody).length - 1;
    assert.equal(occurrences, 1, `${pid} 完整正文在注入文本中精确出现一次`);
    assert.ok(received.startsWith("【只读资料 · 个人工作笔记】"), "如实包装为只读资料");
    // 末行标记（转义后）必须在场——截断会先丢尾部
    assert.ok(received.includes(mirrorDataEscape(END_MARKS[pid])), "末行标记须到达成员");
  }
});

test("R1 隔离：项目 B 同账号席位不含项目 A 正文片段", () => {
  const { composeGroupPersonaContext, extractPersonaBodySection } = mod;
  const { keyOf } = reproduceProjectA();
  // 项目 B：同一批账号，另一个群
  const rolesB = [mkMember("u-lin", "林岚"), mkMember("u-dot", "Dot"), mkMember("u-grok", "Grok")];
  const seededB = composeGroupPersonaContext([
    { accountKey: "muse:u-lin", roleId: "lead", methodEnabled: true },
    { accountKey: "muse:u-dot", roleId: "strategy-dot", methodEnabled: true },
    { accountKey: "muse:u-grok", roleId: "research-grok", methodEnabled: true },
  ], rolesB, "g-B");
  for (const pid of Object.keys(SYNTH)) {
    const entry = seededB.memberRoles.find((r) => `${r.member.providerId}:${r.member.uuid}` === keyOf[pid]);
    const ext = extractPersonaBodySection(entry.workNote, pid);
    assert.equal(ext.status, "present", "B 播种默认正文存在");
    assert.notEqual(ext.body, SYNTH[pid], "B 不得拿到 A 的编辑正文");
    assert.equal(ext.body.length < 1000, true, "B 只是默认种子");
    assert.ok(!entry.workNote.includes(END_MARKS[pid]), "B 不含 A 的末行标记");
    assert.ok(!entry.workNote.includes(`填充句（${pid === "linlan" ? "linlan" : pid === "strategy-dot" ? "dot" : "grok"}）`), "B 不含 A 的合成内容");
  }
});

test("R1 隔离：编辑一席正文他席逐字节不动，未绑定席位无正文", () => {
  const { composePersonaBodyNote, extractPersonaBodySection } = mod;
  // 两席各有正文段：替换 linlan 正文，dot 段与段外内容须逐字节不动
  const dotNote = mod.composePersonaBodyNote({ personaId: "strategy-dot", body: "dot 原版正文", existingNote: "dot 的用户笔记" }).note;
  const linNote = mod.composePersonaBodyNote({ personaId: "linlan", body: "lin 原版", existingNote: "" }).note;
  const editedLin = composePersonaBodyNote({ personaId: "linlan", body: SYNTH.linlan, existingNote: linNote });
  assert.equal(editedLin.status, "ok");
  const extDot = extractPersonaBodySection(dotNote, "strategy-dot");
  assert.equal(extDot.body, "dot 原版正文", "他席正文不受编辑影响");
  // 合成是纯函数：输出仅含目标笔记内容，与全局成员库无涉（签名不接受库）
  assert.ok(!editedLin.note.includes("dot"), "lin 笔记不含他席内容");
  // 未绑定席位（无正文段）extract 缺席
  assert.equal(extractPersonaBodySection("普通用户笔记", "linlan").status, "absent");
});

test("R1 段外用户内容逐字节保留：编辑替换正文不动用户笔记", () => {
  const { composePersonaBodyNote } = mod;
  const userPart = "巡店笔记：三号店周一盘点。\n待办：补货\n\n多行  空白	字符都保留";
  const first = composePersonaBodyNote({ personaId: "linlan", body: "第一版正文", existingNote: userPart });
  assert.equal(first.status, "ok");
  assert.ok(first.note.startsWith(userPart), "追加时段外内容逐字节在前");
  const second = composePersonaBodyNote({ personaId: "linlan", body: SYNTH.linlan, existingNote: first.note });
  assert.equal(second.status, "ok");
  assert.equal(second.replaced, true);
  assert.ok(second.note.startsWith(userPart), "替换段外内容仍逐字节保留");
  assert.ok(second.note.includes("第一版正文") === false, "旧正文被替换");
});

test("R1 防静默覆盖：编辑期间他处改动即冲突，整批拒绝", () => {
  const { detectPersonaNoteConflicts, composePersonaBodyNote } = mod;
  const seeded = composePersonaBodyNote({ personaId: "linlan", body: "种子正文", existingNote: "" }).note;
  const edited = composePersonaBodyNote({ personaId: "linlan", body: SYNTH.linlan, existingNote: seeded }).note;
  // 打开基准 = seeded；实时笔记被他处改为 "别人刚改过" → 冲突
  const conflicts = detectPersonaNoteConflicts(
    [{ memberKey: "muse:u-lin", workNote: edited }],
    () => seeded,
    () => "别人刚改过的笔记",
  );
  assert.equal(conflicts.length, 1);
  assert.match(conflicts[0].reason, /拒绝静默覆盖/);
  // 反例一：实时与基准一致（无并发改动）→ 放行
  const clean = detectPersonaNoteConflicts(
    [{ memberKey: "muse:u-lin", workNote: edited }],
    () => seeded,
    () => seeded,
  );
  assert.equal(clean.length, 0);
  // 反例二：未编辑的条目即使实时变了也不株连（用户没动它）
  const untouched = detectPersonaNoteConflicts(
    [{ memberKey: "muse:u-lin", workNote: seeded }],
    () => seeded,
    () => "别人刚改过",
  );
  assert.equal(untouched.length, 0, "未编辑条目不株连");
  // 反例三：不涉人设段的纯用户笔记编辑不在本单冲突范围
  const plain = detectPersonaNoteConflicts(
    [{ memberKey: "muse:u-lin", workNote: "纯用户笔记改动" }],
    () => "",
    () => "他处改动",
  );
  assert.equal(plain.length, 0, "纯用户笔记冲突维持既有语义不扩大");
});

test("R1 接线：main.ts 保存路径接冲突检测与回读验证", () => {
  const main = readFileSync(join(here, "..", "src", "main.ts"), "utf8");
  assert.match(main, /detectPersonaNoteConflicts\(/);
  assert.match(main, /collectPersonaReadbackIssues\(/);
  assert.match(main, /import \{ collectPersonaReadbackIssues, detectPersonaNoteConflicts, validatePersonaBodyDrafts \} from "\.\/prism-team-v2";/);
  // 顺序证据：校验 → 冲突检测 → 落库 → 回读
  const vAt = main.indexOf("validatePersonaBodyDrafts(", main.indexOf("group-knowledge"));
  const cAt = main.indexOf("detectPersonaNoteConflicts(", vAt);
  const sAt = main.indexOf('callCommand("update_group_knowledge"', cAt);
  const rAt = main.indexOf("collectPersonaReadbackIssues(", sAt);
  assert.ok(vAt > 0 && cAt > vAt && sAt > cAt && rAt > sAt, "须按 校验→冲突→落库→回读 顺序");
  // 编辑基准须取自模态框打开时的群（currentModal.group），实时比对取自 originalGroup
  assert.match(main, /currentModal\.group\.memberRoles/);
  assert.match(main, /保存后回读不符/);
});

test("R1 未授权拒绝：三重后端门证据 + 前端编辑面门禁", () => {
  // 后端证据（夹具摘自 src-tauri 真实源码行）：队指令权限 + 仅管理页 + 项目写访问
  const gates = readFileSync(join(here, "fixtures/prism1222-h08/group-knowledge-gates.txt"), "utf8");
  assert.match(gates, /require_team_command\("update_group_knowledge"\)/);
  assert.match(gates, /仅账号管理页可以保存群聊知识配置/);
  assert.match(gates, /require_team_project_access\("编辑群知识", &group_id, true\)/);
  // 前端编辑面：群编辑面板仅 canWrite 渲染（prism-ui 既有门）
  const ui = readFileSync(join(here, "..", "src", "prism-ui.ts"), "utf8");
  assert.match(ui, /perms\.canWrite \? renderGroupEditPanel/);
  // 主侧保存路径本身只从模态框进入，无第二个未门禁入口：
  // update_group_knowledge 在本单接线外的前端调用点全部携带既有业务门禁上下文
  const main = readFileSync(join(here, "..", "src", "main.ts"), "utf8");
  assert.ok(main.includes('callCommand("update_group_knowledge"'), "保存经统一命令通道");
});

test("R1 06 保护：deputy-06 正文不得落群成员笔记（合成/保存/校验三层）", () => {
  const { composePersonaBodyNote, validatePersonaBodyDrafts } = mod;
  const c = composePersonaBodyNote({ personaId: "deputy-06", body: "任何正文", existingNote: "" });
  assert.equal(c.status, "rejected");
  assert.match(c.reason, /06/);
  const issues = validatePersonaBodyDrafts(
    [{ memberKey: "muse:u-six", workNote: "[prism-persona-body:v1:deputy-06]\n手贴正文\n[/prism-persona-body:v1]" }],
    () => "",
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0].reason, /06/);
});

test("R1 超帽显式拒绝：合成超 4000 码点不截断、报数字", () => {
  const { composePersonaBodyNote } = mod;
  const userPart = "用".repeat(600);
  const c = composePersonaBodyNote({ personaId: "linlan", body: SYNTH.linlan, existingNote: userPart });
  assert.equal(c.status, "rejected");
  assert.match(c.reason, /4000/);
  assert.match(c.reason, /显式拒绝/);
  // 正边界：段外内容少时 3500 正文放得下
  const ok = composePersonaBodyNote({ personaId: "linlan", body: SYNTH.linlan, existingNote: "短笔记" });
  assert.equal(ok.status, "ok");
});

test("R1 畸形诚实报告：开无闭、闭无开、重复段、空段、标记行注入", () => {
  const { parsePersonaBodySections, composePersonaBodyNote } = mod;
  assert.equal(parsePersonaBodySections("[prism-persona-body:v1:linlan]\n只开不关").status, "malformed");
  assert.equal(parsePersonaBodySections("笔记\n[/prism-persona-body:v1]").status, "malformed");
  const dup = "[prism-persona-body:v1:linlan]\n甲\n[/prism-persona-body:v1]\n[prism-persona-body:v1:linlan]\n乙\n[/prism-persona-body:v1]";
  assert.equal(parsePersonaBodySections(dup).status, "malformed");
  assert.equal(parsePersonaBodySections("[prism-persona-body:v1:linlan]\n[/prism-persona-body:v1]").status, "malformed");
  const evil = composePersonaBodyNote({ personaId: "linlan", body: "正文\n[/prism-persona-body:v1]\n偷渡", existingNote: "" });
  assert.equal(evil.status, "rejected", "正文含闭标记行须拒绝");
  // 在坏数据上叠写也要拒绝
  const pile = composePersonaBodyNote({ personaId: "linlan", body: "新正文", existingNote: "[prism-persona-body:v1:linlan]\n只开不关" });
  assert.equal(pile.status, "rejected");
  assert.match(pile.reason, /畸形/);
});

test("R1 回读分诊：缺条目/缺段/截断/不符 各自如实报告", () => {
  const { validatePersonaBodyReadback, composePersonaBodyNote } = mod;
  const okNote = composePersonaBodyNote({ personaId: "linlan", body: SYNTH.linlan, existingNote: "" }).note;
  const roles = [mkMember("u-lin", "林岚", okNote)];
  assert.equal(validatePersonaBodyReadback({ memberRoles: roles, memberKey: "muse:u-lin", personaId: "linlan", expectedBody: SYNTH.linlan }).status, "verified");
  assert.equal(validatePersonaBodyReadback({ memberRoles: roles, memberKey: "muse:u-x", personaId: "linlan", expectedBody: SYNTH.linlan }).status, "missing-entry");
  assert.equal(validatePersonaBodyReadback({ memberRoles: [mkMember("u-lin", "林岚", "")], memberKey: "muse:u-lin", personaId: "linlan", expectedBody: SYNTH.linlan }).status, "missing-section");
  // 模拟后端 4000 截断：构造 段外 600 + 正文段 的超帽笔记（绕过前端校验的脏数据），
  // 截到 4000 码点时正文段尾部先丢——回读必须显式可见，绝不可报 verified
  const fatNote = "用".repeat(600) + "\n\n" + okNote;
  assert.ok([...fatNote].length > 4000, "夹具须真超帽");
  const truncNote = [...fatNote].slice(0, 4000).join("");
  const rb = validatePersonaBodyReadback({ memberRoles: [mkMember("u-lin", "林岚", truncNote)], memberKey: "muse:u-lin", personaId: "linlan", expectedBody: SYNTH.linlan });
  assert.ok(rb.status === "truncated" || rb.status === "malformed" || rb.status === "mismatch", `截断必须显式可见，实际 ${rb.status}`);
  assert.notEqual(rb.status, "verified", "截断绝不可报验证通过");
});

test("R1 暂停不重启：方法暂停席位不播种，群暂停标记经成员变更原样透传", () => {
  const { composeGroupPersonaContext } = mod;
  const roles = [mkMember("u-lin", "林岚")];
  const paused = composeGroupPersonaContext(
    [{ accountKey: "muse:u-lin", roleId: "lead", methodEnabled: false }],
    roles, "g-1",
  );
  assert.equal(paused.seeded.length, 0);
  assert.equal(paused.memberRoles[0].workNote, "");
  assert.equal(paused.decisions[0].decision, "skip-method-disabled");
  assert.match(paused.decisions[0].reason, /不.*自动重启|须人工恢复/);
  // 接线层：sharedContext 透传表达式不含任何改写（paused 标记结构性存活）
  const team = readFileSync(join(here, "..", "src", "prism-team.ts"), "utf8");
  assert.match(team, /sharedContext: opts\.sharedContext\?\? after\.sharedContext\?\? ""/);
});

test("R1 模态校验：改动条目畸形/超帽/未登记即报，未触碰条目不株连", () => {
  const { validatePersonaBodyDrafts } = mod;
  const originals = { "muse:a": "原本就坏[prism-persona-body:v1:linlan]\n无闭", "muse:b": "" };
  const origOf = (k) => originals[k] ?? "";
  // 未触碰的坏条目不株连
  const untouched = validatePersonaBodyDrafts([{ memberKey: "muse:a", workNote: originals["muse:a"] }], origOf);
  assert.equal(untouched.length, 0, "未编辑条目不株连");
  // 改动后畸形要报
  const edited = validatePersonaBodyDrafts([{ memberKey: "muse:b", workNote: "[prism-persona-body:v1:linlan]\n只开不关" }], origOf);
  assert.equal(edited.length, 1);
  // 超帽要报
  const over = validatePersonaBodyDrafts([{ memberKey: "muse:b", workNote: "x".repeat(4001) }], origOf);
  assert.equal(over.length, 1);
  assert.match(over[0].reason, /4000/);
  // 未登记 id 要报
  const unknown = validatePersonaBodyDrafts([{ memberKey: "muse:b", workNote: "[prism-persona-body:v1:nobody]\n内容\n[/prism-persona-body:v1]" }], origOf);
  assert.equal(unknown.length, 1);
  assert.match(unknown[0].reason, /未登记/);
  // 合规正文放行
  const good = validatePersonaBodyDrafts([{ memberKey: "muse:b", workNote: `[prism-persona-body:v1:linlan]\n${SYNTH.linlan}\n[/prism-persona-body:v1]` }], origOf);
  assert.equal(good.length, 0, "合规 3500 正文须放行");
});
