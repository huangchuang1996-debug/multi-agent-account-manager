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
    tables,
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
function hostDouble() {
  const records = [];
  const host = {
    sessionSubject: OWNER,
    records,
    readVerifiedOwnerApproval(query) {
      return records.find((r) => r.decisionId === query.decisionId) ?? null;
    },
    currentOwnerSubject() { return host.sessionSubject; },
    grant(topic, proposal) {
      records.push({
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
      });
    },
  };
  return host;
}
function makeLoop(host = hostDouble()) {
  const roster = createEightSeatRoster(eightRegs());
  assert.equal(roster.ok, true);
  const loop = createEightSeatLoop({
    feishu: mockFeishu(), roster: roster.roster, store: STORE, projectId: PROJECT,
    now: () => NOW, hostApprovals: host,
  });
  loop._host = host;
  return loop;
}
async function chainToDelivered(loop) {
  const intake = await loop.openFormalIntake("m01", "sc-01", { title: "虚构：午间等位差评上升", evidence: "虚构证据 ex-1" });
  assert.equal(intake.ok, true);
  const t = intake.topic;
  const post = loop.postToTopic(t, "@01 @02 @03 @04 @05 @06 @Dot @Grok 请各自就位", "user");
  assert.equal(post.ok, true);
  const seats = new Set(post.wake.map(id => id.replace(/^m/, "").replace("dot", "Dot").replace("grok", "Grok")));
  assert.equal(post.wake.length, 8, "八席应全部被唤醒收件");
  for (const s of ["01", "02", "03", "04", "05", "06", "Dot", "Grok"]) assert.ok(seats.has(s), `缺${s}席收件`);
  const prop = loop.propose(t, { executor: "m02", reviewer: "m03", metric: "排队差评占比", hours: 72, actions: ["等位提示优化"] }, "m01", "sc-01");
  assert.equal(prop.ok, true);
  loop._host.grant(t, prop.proposal);
  const adopt = await loop.adopt(t, prop.proposal, "宿主审批台", OWNER, "host-console");
  assert.equal(adopt.ok, true);
  assert.equal(adopt.workOrders.length, 1);
  const order = adopt.workOrders[0];
  const claim = loop.claimOrder(order, "m02", order.revision, "sc-02");
  assert.equal(claim.ok, true);
  const deliver = loop.deliverOrder(order, "m02", "已完成等位提示优化（虚构交付）", "att-虚构-1", true, "sc-02");
  assert.equal(deliver.status, "accepted", "回执受理");
  assert.equal(order.state, "delivered", "工单达交付态");
  return { t, order, prop };
}

test("同单八席全链：一个决策编号贯穿 拍板→领单→交付→独立实收→复核→复盘", async () => {
  const loop = makeLoop();
  const { t, order } = await chainToDelivered(loop);
  const receipt = loop.confirmReceipt(order, "m04", "sc-04", "原件已开可查，关联正确（虚构核验）");
  assert.equal(receipt.ok, true);
  assert.equal(order.state, "readback", "实收后应达 readback 态");
  assert.equal(loop.receiptOf(order).receiver, "m04");
  const review = loop.reviewOrder(order, "m03", "pass", "交付与证据一致（虚构意见）", "sc-03");
  assert.equal(review.ok, true);
  assert.equal(order.state, "reviewed");
  const retro = loop.retrospect(t, { outcome: "等位差评占比下降（虚构结论）", sampleSufficient: true }, "m01", "sc-01");
  assert.equal(retro.ok, true);
  assert.equal(retro.nextProposal.basedOn, t.decisionId, "同一决策链贯穿");
});

test("五席实验面板产物不得计入正式收件", async () => {
  const loop = makeLoop();
  const labMembers = [
    { id: "m01", name: "01", seat: "01" }, { id: "m02", name: "02", seat: "02" }, { id: "m03", name: "03", seat: "03" },
    { id: "m05", name: "05", seat: "05" }, { id: "grok", name: "Grok", seat: "Grok" },
  ];
  const lab = firstRound({ feishu: mockFeishu(), members: labMembers, store: "测试店甲号", now: NOW });
  const labTopic = await lab.openAnomalyTopic({ title: "实验室议题", evidence: "虚构" });
  const labProp = lab.propose(labTopic, { executor: "m02", reviewer: "m03", metric: "x", hours: 1, actions: ["a"] });
  const labAdopt = await lab.adopt(labTopic, labProp, "lab-device", "m01");
  assert.equal(labAdopt.ok, true);
  assert.equal(labAdopt.demoOnly, true);
  const labOrder = labAdopt.workOrders[0];
  assert.equal(loop.claimOrder(labOrder, "m02", labOrder.revision, "sc-02").ok, false);
  assert.match(loop.claimOrder(labOrder, "m02", labOrder.revision, "sc-02").reason, /非正式收件/);
  assert.equal(loop.deliverOrder(labOrder, "m02", "x", "a1", true, "sc-02").status, "rejected");
  assert.equal(loop.confirmReceipt(labOrder, "m04", "sc-04", "x").ok, false);
  assert.equal(loop.reviewOrder(labOrder, "m03", "pass", "x", "sc-03").ok, false);
  assert.equal(loop.postToTopic(labTopic, "@02 hi", "user").ok, false);
  assert.equal(loop.propose(labTopic, { executor: "m02", reviewer: "m03", metric: "x", hours: 1, actions: ["a"] }, "m01", "sc-01").ok, false);
  const r = await loop.adopt(labTopic, labProp, "dev", "m01", "sc-01");
  assert.equal(r.ok, false);
  assert.match(r.reason, /实验面板|非正式/);
  assert.equal(loop.isFormalIntake(labTopic.decisionId), null, "实验议题无正式收件登记");
});

test("身份去重：名册同人重复登记拒绝；执行复核同主体拒绝", async () => {
  const dup = eightRegs();
  dup[2] = { memberId: "m03", seat: "03", identity: "ops-lead", sidechatId: "sc-03" };
  const bad = createEightSeatRoster(dup);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(";"), /身份去重/);
  assert.equal(createEightSeatRoster(eightRegs().slice(0, 7)).ok, false, "缺Grok席应拒");
  const dupSc = eightRegs(); dupSc[3] = { ...dupSc[3], sidechatId: "sc-01" };
  assert.equal(createEightSeatRoster(dupSc).ok, false, "旁聊重复应拒");
  const loop = makeLoop();
  const intake = await loop.openFormalIntake("m01", "sc-01", { title: "x", evidence: "x" });
  const prop = loop.propose(intake.topic, { executor: "m02", reviewer: "m02", metric: "x", hours: 1, actions: ["a"] }, "m01", "sc-01");
  assert.equal(prop.ok, false, "同成员执行+复核应拒");
  assert.match(prop.reason, /不得自审|身份去重/);
  const prop2 = loop.propose(intake.topic, { executor: "outsider", reviewer: "m03", metric: "x", hours: 1, actions: ["a"] }, "m01", "sc-01");
  assert.equal(prop2.ok, false);
  assert.match(prop2.reason, /未登记/);
});

test("只用登记旁聊：未登记/错配旁聊的动作一律拒绝", async () => {
  const loop = makeLoop();
  const bad = await loop.openFormalIntake("m01", "sc-random-unregistered", { title: "x", evidence: "x" });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /登记的独立旁聊/);
  const bad2 = await loop.openFormalIntake("m02", "sc-01", { title: "x", evidence: "x" });
  assert.equal(bad2.ok, false);
  const bad3 = await loop.openFormalIntake("stranger", "sc-x", { title: "x", evidence: "x" });
  assert.equal(bad3.ok, false);
  const { order } = await chainToDelivered(loop);
  assert.equal(loop.confirmReceipt(order, "m04", "sc-03", "x").ok, false, "04用03旁聊应拒");
  assert.equal(loop.reviewOrder(order, "m03", "pass", "x", "sc-02").ok, false, "03用02旁聊应拒");
});

test("独立实收纪律：未实收不得复核；执行人自收拒绝；重复实收拒绝", async () => {
  const loop = makeLoop();
  const { order } = await chainToDelivered(loop);
  const early = loop.reviewOrder(order, "m03", "pass", "x", "sc-03");
  assert.equal(early.ok, false);
  assert.match(early.reason, /先独立实收/);
  const self = loop.confirmReceipt(order, "m02", "sc-02", "x");
  assert.equal(self.ok, false);
  assert.equal(loop.confirmReceipt(order, "m04", "sc-04", "  ").ok, false);
  assert.equal(loop.confirmReceipt(order, "m04", "sc-04", "原件可开，关联正确").ok, true);
  const again = loop.confirmReceipt(order, "m05", "sc-05", "再次确认");
  assert.equal(again.ok, false);
  assert.match(again.reason, /重复实收/);
});

test("拍板幂等：跨端重放与双击只生成一组工单", async () => {
  const loop = makeLoop();
  const intake = await loop.openFormalIntake("m01", "sc-01", { title: "x", evidence: "x" });
  const t = intake.topic;
  const prop = loop.propose(t, { executor: "m02", reviewer: "m03", metric: "x", hours: 1, actions: ["a1", "a2"] }, "m01", "sc-01");
  loop._host.grant(t, prop.proposal);
  const a1 = await loop.adopt(t, prop.proposal, "手机", OWNER, "host-console");
  assert.equal(a1.ok, true);
  assert.equal(a1.workOrders.length, 2);
  const a2 = await loop.adopt(t, prop.proposal, "Mac", OWNER, "host-console");
  assert.equal(a2.ok, false, "跨端重放拒绝");
  const a3 = await loop.adopt(t, prop.proposal, "手机", OWNER, "host-console");
  assert.equal(a3.ok, false, "双击重放拒绝");
  assert.equal(loop.countOrders(t), 2, "仍只有一组工单");
  const t2 = (await loop.openFormalIntake("m01", "sc-01", { title: "y", evidence: "y" })).topic;
  const prop2 = loop.propose(t2, { executor: "m02", reviewer: "m03", metric: "x", hours: 1, actions: ["a"] }, "m01", "sc-01");
  const notBoss = await loop.adopt(t2, prop2.proposal, "dev", "m02", "sc-02");
  assert.equal(notBoss.ok, false);
  assert.match(notBoss.reason, /主理人原审批|缺失/);
});

test("恢复：快照还原后工单与实收连续，重放仍拒，无自动重派", async () => {
  const feishu = mockFeishu();
  const roster = createEightSeatRoster(eightRegs()).roster;
  const host = hostDouble();
  const loop = createEightSeatLoop({
    feishu, roster, store: STORE, projectId: PROJECT, now: () => NOW, hostApprovals: host,
  });
  loop._host = host;
  const { t, order } = await chainToDelivered(loop);
  const ordersDecisionId = t.decisionId;
  assert.equal(loop.confirmReceipt(order, "m04", "sc-04", "实收核验通过").ok, true);
  const snap = loop.snapshot();
  const restored = restoreEightSeatLoop(snap, {
    feishu, roster, store: STORE, projectId: PROJECT, now: () => NOW, hostApprovals: host,
  });
  assert.equal(restored.redispatchCount(), 0, "恢复不得自动重派");
  const orders = restored.ordersOf({ decisionId: ordersDecisionId });
  assert.equal(orders.length, 1);
  assert.equal(orders[0].state, "readback", "实收态随快照连续");
  assert.equal(restored.confirmReceipt(orders[0], "m05", "sc-05", "重复确认").ok, false);
  assert.equal(restored.reviewOrder(orders[0], "m03", "pass", "复核通过", "sc-03").ok, true);
});
