import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const result=await build({stdin:{contents:'export * from "./src/prism-hive-eightseat"; export * from "./src/prism-first-round";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const {createEightSeatRoster, createEightSeatLoop, restoreEightSeatLoop, firstRound}=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW = Date.parse("2026-12-20T10:00:00+08:00");
const STORE = "虚构店八席";
const PROJECT = "proj-fiction-h53e";
const OWNER = "sales-owner-subject";

function mockFeishu() {
  const tables = new Map();
  return {
    async read(key) { return tables.get(key) ?? null; },
    async write(key, value, expectedRevision) {
      const cur = tables.get(key);
      if ((cur?.revision ?? 0) !== expectedRevision) return { ok: false, reason: "revision_conflict" };
      tables.set(key, { ...value, revision: (cur?.revision ?? 0) + 1 });
      return { ok: true, revision: (cur?.revision ?? 0) + 1 };
    },
    async readback(key) { const v = tables.get(key); return v ? { ...v } : null; },
  };
}

function eightRegs() {
  return [
    { memberId: "m01", seat: "01", identity: "video-editor-01", sidechatId: "sc-01" },
    { memberId: "m02", seat: "02", identity: "ops-lead", sidechatId: "sc-02" },
    { memberId: "m03", seat: "03", identity: "reviewer-chen", sidechatId: "sc-03" },
    { memberId: "m04", seat: "04", identity: "data-li", sidechatId: "sc-04" },
    { memberId: "m05", seat: "05", identity: "market-wang", sidechatId: "sc-05" },
    { memberId: "m06", seat: "06", identity: "model-06", sidechatId: "sc-06-independent" },
    { memberId: "mdot", seat: "Dot", identity: "model-dot", sidechatId: "sc-dot" },
    { memberId: "mgrok", seat: "Grok", identity: "model-grok", sidechatId: "sc-grok" },
  ];
}

function hostDouble(init = {}) {
  const records = init.records ?? [];
  const host = {
    sessionSubject: init.sessionSubject ?? OWNER,
    records,
    readVerifiedOwnerApproval(query) {
      return records.find((r) => r.decisionId === query.decisionId) ?? records[0] ?? null;
    },
    currentOwnerSubject() { return host.sessionSubject; },
  };
  return host;
}

function approvalFor(topic, proposal, over = {}) {
  return {
    approvalId: `appr-${topic.decisionId}-v${proposal.version}`,
    decisionId: topic.decisionId,
    proposalVersion: proposal.version,
    store: STORE,
    projectId: PROJECT,
    actions: [...proposal.actions],
    ownerSubjectId: OWNER,
    status: "active",
    issuedAt: NOW - 60_000,
    expiresAt: NOW + 3_600_000,
    ...over,
  };
}

function makeLoop(host,clock=()=>NOW) {
  const roster = createEightSeatRoster(eightRegs());
  assert.equal(roster.ok, true);
  return createEightSeatLoop({
    feishu: mockFeishu(),
    roster: roster.roster,
    store: STORE,
    projectId: PROJECT,
    now: clock,
    hostApprovals: host,
  });
}

async function openAndPropose(loop, actions = ["剪辑字幕"]) {
  const intake = await loop.openFormalIntake("m01", "sc-01", { title: "虚构：成片字幕", evidence: "ex-h53e" });
  assert.equal(intake.ok, true);
  const prop = loop.propose(intake.topic, {
    executor: "m02", reviewer: "m03", metric: "字幕差错", hours: 24, actions,
  }, "m02", "sc-02");
  assert.equal(prop.ok, true);
  return { topic: intake.topic, proposal: prop.proposal };
}

test("反例：m01 视频剪辑席在旁聊不得自行正式拍板", async () => {
  const host = hostDouble();
  const loop = makeLoop(host);
  const { topic, proposal } = await openAndPropose(loop);
  const adopt = await loop.adopt(topic, proposal, "旁聊-01", "m01", "sc-01");
  assert.equal(adopt.ok, false);
  assert.match(adopt.reason, /主理人原审批|宿主/);
  assert.equal(loop.countOrders(topic), 0);
});

test("禁止直接信任客户端布尔标志或席位号", async () => {
  const host = hostDouble();
  const loop = makeLoop(host);
  const { topic, proposal } = await openAndPropose(loop);
  const adopt = await loop.adopt(topic, proposal, "旁聊-01", "m01", "sc-01", {
    approved: true, verified: true, seat: "01", ownerApproved: true,
  });
  assert.equal(adopt.ok, false);
  assert.equal(loop.countOrders(topic), 0);
});

test("宿主原审批匹配决定、方案版本、项目门店与动作范围后才可正式派单", async () => {
  const host = hostDouble();
  const loop = makeLoop(host);
  const { topic, proposal } = await openAndPropose(loop);
  host.records.push(approvalFor(topic, proposal));
  const adopt = await loop.adopt(topic, proposal, "宿主审批台", OWNER, "host-console");
  assert.equal(adopt.ok, true);
  assert.equal(adopt.workOrders.length, 1);
});

test("缺失、撤销、过期的主理人原审批一律拒绝", async () => {
  for (const over of [
    null,
    { status: "revoked" },
    { status: "expired" },
    { expiresAt: NOW - 1 },
  ]) {
    const host = hostDouble();
    const loop = makeLoop(host);
    const { topic, proposal } = await openAndPropose(loop);
    if (over) host.records.push(approvalFor(topic, proposal, over));
    const adopt = await loop.adopt(topic, proposal, "宿主审批台", OWNER, "host-console");
    assert.equal(adopt.ok, false, JSON.stringify(over));
    assert.match(adopt.reason, /缺失|撤销|过期/);
    assert.equal(loop.countOrders(topic), 0);
  }
});

test("决定、版本、门店、项目或动作范围不匹配则拒绝", async () => {
  const cases = [
    { decisionId: "D-other" },
    { proposalVersion: 99 },
    { store: "另一虚构店" },
    { projectId: "proj-other" },
    { actions: ["未批准动作"] },
  ];
  for (const over of cases) {
    const host = hostDouble();
    const loop = makeLoop(host);
    const { topic, proposal } = await openAndPropose(loop);
    host.records.push(approvalFor(topic, proposal, over));
    const adopt = await loop.adopt(topic, proposal, "宿主审批台", OWNER, "host-console");
    assert.equal(adopt.ok, false, JSON.stringify(over));
    assert.match(adopt.reason, /不匹配|超出/);
  }
});

test("重放：同一原审批不得二次正式派单", async () => {
  const host = hostDouble();
  const loop = makeLoop(host);
  const { topic, proposal } = await openAndPropose(loop);
  host.records.push(approvalFor(topic, proposal));
  const a1 = await loop.adopt(topic, proposal, "宿主审批台", OWNER, "host-console");
  assert.equal(a1.ok, true);
  const a2 = await loop.adopt(topic, proposal, "另一端", OWNER, "host-console");
  assert.equal(a2.ok, false);
  assert.equal(loop.countOrders(topic), 1);
});

test("账号切换：宿主会话主体离开主理人后拒绝正式执行", async () => {
  const host = hostDouble();
  const loop = makeLoop(host);
  const { topic, proposal } = await openAndPropose(loop);
  host.records.push(approvalFor(topic, proposal));
  host.sessionSubject = "switched-other-account";
  const adopt = await loop.adopt(topic, proposal, "宿主审批台", OWNER, "host-console");
  assert.equal(adopt.ok, false);
  assert.match(adopt.reason, /账号|主体|会话/);
  assert.equal(loop.countOrders(topic), 0);
});

test("同人复核：执行人不得自审，席位身份不得冒充主理人审批", async () => {
  const host = hostDouble();
  const loop = makeLoop(host);
  const intake = await loop.openFormalIntake("m02", "sc-02", { title: "x", evidence: "x" });
  const self = loop.propose(intake.topic, {
    executor: "m02", reviewer: "m02", metric: "x", hours: 1, actions: ["a"],
  }, "m02", "sc-02");
  assert.equal(self.ok, false);
  const { topic, proposal } = await openAndPropose(loop);
  host.records.push(approvalFor(topic, proposal, { ownerSubjectId: "video-editor-01" }));
  host.sessionSubject = "video-editor-01";
  const adopt = await loop.adopt(topic, proposal, "旁聊-01", "m01", "sc-01");
  assert.equal(adopt.ok, false, "01 剪辑席主体不得当作销售系统主理人");
});

test("授权范围内细节无需重复审批：领单交付复核沿用原审批", async () => {
  const host = hostDouble();
  const loop = makeLoop(host);
  const { topic, proposal } = await openAndPropose(loop);
  host.records.push(approvalFor(topic, proposal));
  const adopt = await loop.adopt(topic, proposal, "宿主审批台", OWNER, "host-console");
  assert.equal(adopt.ok, true);
  const order = adopt.workOrders[0];
  host.records.length = 0; // 后续细节不得再向宿主索取新审批
  assert.equal(loop.claimOrder(order, "m02", order.revision, "sc-02").ok, true);
  assert.equal(loop.deliverOrder(order, "m02", "虚构交付", "att-1", true, "sc-02").status, "accepted");
  assert.equal(loop.confirmReceipt(order, "m04", "sc-04", "原件可开").ok, true);
  assert.equal(loop.reviewOrder(order, "m03", "pass", "独立复核通过", "sc-03").ok, true);
});

test("原链路：正式收件到复盘仍以同一决策编号贯穿", async () => {
  const host = hostDouble();
  const loop = makeLoop(host);
  const { topic, proposal } = await openAndPropose(loop, ["等位提示优化"]);
  host.records.push(approvalFor(topic, proposal));
  const adopt = await loop.adopt(topic, proposal, "宿主审批台", OWNER, "host-console");
  const order = adopt.workOrders[0];
  loop.claimOrder(order, "m02", order.revision, "sc-02");
  loop.deliverOrder(order, "m02", "已完成（虚构）", "att-1", true, "sc-02");
  loop.confirmReceipt(order, "m04", "sc-04", "原件已开");
  loop.reviewOrder(order, "m03", "pass", "一致", "sc-03");
  const retro = loop.retrospect(topic, { outcome: "虚构结论", sampleSufficient: true }, "m02", "sc-02");
  assert.equal(retro.ok, true);
  assert.equal(retro.nextProposal.basedOn, topic.decisionId);
});

test("老实验演示可跑通，但产物不得进入正式派单", async () => {
  const lab = firstRound({
    feishu: mockFeishu(),
    members: [
      { id: "m01", name: "01", seat: "01" },
      { id: "m02", name: "02", seat: "02" },
      { id: "m03", name: "03", seat: "03" },
    ],
    store: "测试店甲号",
    now: NOW,
  });
  const labTopic = await lab.openAnomalyTopic({ title: "实验室议题", evidence: "虚构" });
  const labProp = lab.propose(labTopic, { executor: "m02", reviewer: "m03", metric: "x", hours: 1, actions: ["a"] });
  const labAdopt = await lab.adopt(labTopic, labProp, "lab-device", "m01");
  assert.equal(labAdopt.ok, true);
  assert.equal(labAdopt.demoOnly, true);

  const host = hostDouble();
  const loop = makeLoop(host);
  const labOrder = labAdopt.workOrders[0];
  assert.equal(loop.claimOrder(labOrder, "m02", labOrder.revision, "sc-02").ok, false);
  const injected = await loop.adopt(labTopic, labProp, "dev", "m01", "sc-01");
  assert.equal(injected.ok, false);
});

test("打开议题后，原审批到期不得再派单",async()=>{
  let current=NOW;
  const host=hostDouble(),loop=makeLoop(host,()=>current);
  const {topic,proposal}=await openAndPropose(loop);
  host.records.push(approvalFor(topic,proposal));
  current+=3600001;
  const result=await loop.adopt(topic,proposal,"desktop",OWNER,"host-console");
  assert.equal(result.ok,false);
  assert.match(result.reason,/过期/);
  assert.equal(loop.countOrders(topic),0);
});
