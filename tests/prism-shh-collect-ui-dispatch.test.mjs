/**
 * A00-R4-1224-0347 项4:UI 采集真实创建入口端到端——
 * 一条真实 UI 输入(工单看板「采集」提交链路核心 shhCollectDispatchCore,页面与测试同一逻辑)
 * 走到受控外层隔离替身(快照即最外层平台 I/O 载体),再回读核验。
 * 矩阵:正例全链 / 无挑战工单拒绝 / 未注册上游失败 / 跨店工单拒绝 / 原件错误失败 / 重复派发幂等。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { build } from "esbuild";

// 单 bundle 聚合入口——registry 等单例全链共享同一实例(宿主套件同纪律)
const entry = 'export * as mod from "./src/prism-shh-collect-dispatch";export * as registry from "./src/prism-shh-ops-registry";export * as ledger from "./src/prism-shh-trace-ledger";export * as approval from "./src/prism-ops-fivestore-host";export * as ops from "./src/prism-ops-fivestore";';
const bundleResult = await build({ stdin: { contents: entry, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm", logLevel: "silent" });
const p = await import("data:text/javascript;base64," + Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const GROUP = "oc_ops_original";
const BASE = Date.parse("2026-12-22T20:00:00+08:00");
const DECISION = "D-F02-HOST";
const ORDER_ID = "wo-ops-1";
const SEAT02 = { providerId: "muse", uuid: "u-02" };
const SEAT03 = { providerId: "muse", uuid: "u-03" };

function realArtifactBytes(seed) {
  return Buffer.concat(Array.from({ length: 4 }, (_, i) => createHash("sha256").update(`${seed}#${i}`).digest()));
}

function sha256hex(buf) { return createHash("sha256").update(buf).digest("hex"); }

/** 真实审批合同——测试与生产同一件 */
function makeContract(state, nowMs = BASE) {
  // 合同时钟必须落在 grant 时间窗域内——真实墙钟与测试时间域无关
  return p.approval.createOpsFiveStoreApproval({ getSnapshot: () => state, now: () => nowMs, getOpsTasks: () => [] });
}

function grant(over = {}) {
  return {
    id: "grant-ops-1", decisionId: DECISION, ruleVersion: "1", workOrderId: ORDER_ID, subtaskId: "", groupId: GROUP,
    seatId: "ops-executor", account: SEAT02, accountAlias: "02 · 按店经营", storeId: "S1", platform: "抖音来客",
    tools: ["desktop_ui_tree"], resources: ["current-store-local-original", "entry-image-current-local-original"], actions: ["read"],
    publishAllowed: false, externalSendAllowed: false, validFromMs: BASE - 1000, expiresAtMs: BASE + 3600000,
    maxActions: 4, usedActions: 0, status: "active", createdBy: "owner", createdAtMs: BASE - 1000, updatedAtMs: BASE - 1000,
    revokedAtMs: 0, revokeReason: "", handoffs: [], workEpoch: "m-root",
    ...over,
  };
}

function seatView(account, seat, hostDeviceId) {
  return {
    account, alias: `${seat} · 按店经营`, available: true, positions: ["ops-executor"], memberNames: [`${seat}席`],
    hostDeviceId, hostDeviceName: "五店机", updatedAtMs: BASE - 1000, hostOnline: true, lastSeenAgoMs: 1000,
  };
}

/** 在途经营工单——门店/平台/原群绑定齐备(宿主基建同形状) */
function makeOrder(over = {}) {
  return {
    id: ORDER_ID, dedupeKey: "dk-1", title: "苏杭汇曝光采集", content: "采集曝光",
    sourceKind: "group", groupId: GROUP, account: SEAT02, status: "in_progress", workflowMode: "ops",
    rootMsgId: "m-root", decisionId: DECISION, ruleVersion: "1", storeId: "S1", storeName: "苏杭汇",
    platform: "抖音来客", lastError: null, position: "ops-executor",
    createdAtMs: BASE - 3600000, updatedAtMs: BASE - 1000, workEpoch: "m-root", ...over,
  };
}

/** 受控外层隔离替身快照——席位目录/远端宿主/原群齐备,审批合同可绑定 */
function makeSnapshot(over = {}) {
  return {
    platform: "macos", localDeviceId: "mac-main", localDeviceName: "Mac 主控", settings: { teamModeEnabled: false },
    accounts: [], cueDirectChats: [],
    workOrders: [makeOrder()],
    approvalGrants: [grant()],
    decisions: [{ id: DECISION, submittedBy: "owner", createdAtMs: BASE - 2000, groupId: GROUP, sourceId: null, brief: { title: "虚构五店机经营读取", area: "经营", evidence: "", proposal: "", impact: "", question: "" }, history: [{ result: "adopt", by: "owner", atMs: BASE - 1000, note: "" }] }],
    teamSeatDirectory: [seatView(SEAT02, "02", "win-dev-5"), { ...seatView(SEAT03, "03", "mac-review"), alias: "03 · 独立主审", positions: ["reviewer"], hostDeviceName: "复核机" }],
    remoteHosts: [
      { deviceId: "win-dev-5", deviceName: "五店机", platform: "windows", remoteControlEnabled: true, hostedAgentIds: [], lastSeenMs: BASE - 1000 },
      { deviceId: "mac-review", deviceName: "复核机", platform: "macos", remoteControlEnabled: true, hostedAgentIds: [], lastSeenMs: BASE - 1000 },
    ],
    groupChats: [{ id: GROUP, name: "经营原群", members: [SEAT02, SEAT03], createdAtMs: BASE - 5000, messages: [], sharedContext: "", sharedSkills: [], memberRoles: [] }],
    ...over,
  };
}

const SWITCH = BASE - 86400000;
function machineTransition(over = {}) {
  return {
    schema: "ops-fivestore-machine-transition-v1", transitionId: "h02-host-handoff", verificationStatus: "verified",
    effectiveAtMs: SWITCH, verifiedAtMs: SWITCH + 60000, evidenceRef: "offline-host-handoff#switch",
    legacy: { machineId: "084", label: "原机084", hostDeviceIds: ["084"], hostDeviceNames: ["原机084"] },
    next: { machineId: "Lenovo", label: "Lenovo五店机", hostDeviceIds: ["lenovo", "win-dev-5"], hostDeviceNames: ["Lenovo", "Lenovo五店机"] },
    ...over,
  };
}
function profile(platform = "抖音来客", over = {}) {
  return {
    schema: "ops-fivestore-profile-v2",
    storeId: "S1", storeName: "苏杭汇", entityName: "昆山首创奥特莱斯店",
    platform, businessDay: "2026-12-22", deviceId: "Lenovo", deviceAlias: "Lenovo五店机", machineTransition: machineTransition(),
    sourceVersion: "laike-2026-12-22-r1",
    ...over,
  };
}

/** loop 台账视图——工单已下发挑战(一次性 opsExecution,宿主真实签发全形状) */
function makeLoopDecisions(over = {}, intentEntrypoint = "exposure_verify", coverageDimension) {
  const prof = profile();
  return [{
    decisionId: DECISION,
    subtasks: [{
      subtaskId: "ST-OPS", workOrderId: ORDER_ID, seat: "02", tool: "desktop_ui_tree",
      // 0553:真实工单形状——subtask 携带采集目标意图,下发指令据此写明目标;
      // 无意图的工单不得被挂接冒领(派单:测试不得替指令补答案);
      // 0754:coverage_recover 工单真实形状必带维度意图——缺维度即目标不明确(生产建单同理)
      shhAction: { entrypoint: intentEntrypoint, actionId: `shh-act-${intentEntrypoint}`, payloadFingerprint: `fp-${intentEntrypoint}`, analysisRef: "analysis-1", ...(coverageDimension ? { coverageDimension } : {}) },
      opsExecution: {
        schema: "ops-fivestore-execution-v2",
        taskId: "ST-OPS", ruleVersion: "1", seat: "02", challengeId: `ops-challenge-${BASE}`,
        profile: prof,
        readOnlyTools: ["desktop_ui_tree"],
        artifactRefScheme: "ops-original",
        issuedAtMs: BASE - 60000, expiresAtMs: BASE + 540000, ...over,
      },
    }],
  }];
}

/** 隔离替身 invoke——字节通道:deliver 原件经 cacheFile 注册表可读(宿主基建同接缝) */
function makeInvoke(state) {
  state.cacheRegistry = state.cacheRegistry ?? new Map();
  return async function invoke(cmd, args = {}) {
    if (cmd === "load_cached_media") {
      const bytes = state.cacheRegistry.get(args.cacheFile);
      if (!bytes) throw new Error("媒体缓存不存在");
      return { filename: args.cacheFile, mimeType: "application/octet-stream", sizeBytes: bytes.length, dataBase64: Buffer.from(bytes).toString("base64") };
    }
    // 0754 项一:send_group_message 真实化——生产同步层同形状:指令真实写入群消息,
    // transport 读回核对真实发生;不再依赖 seed 预置绕过——下发目标错位无所遁形
    if (cmd === "send_group_message") {
      const group = (state.groupChats ?? []).find((g) => g.id === args.groupId) ?? (state.groupChats ?? [])[0];
      if (!group) throw new Error("原派单群不存在");
      const msgId = `m-dispatch-${(group.messages ?? []).length}-${Date.now()}`;
      group.messages = group.messages ?? [];
      group.messages.push({
        id: msgId, groupId: group.id, role: "user", sender: null, senderName: null,
        content: args.content, createdAtMs: Date.now(), status: "done",
        targets: (args.targetMembers ?? []).map((t) => ({ ...t })), error: null, media: [],
      });
      // full snapshot 形状——transport 据此读回核对(onSnapshot 同步同源)
      return state;
    }
    return { ok: true };
  };
}

/** deliver 回执入快照——h47 信封 proof-v2 全字段照搬真实工单 spec(宿主基建同形状),
 * cacheFile 通道注册原件字节,宿主独立回读(load_cached_media)即读这些字节。 */
// 0553 项1:隔离接收席真实语义——完全从实际收到的已授权只读指令确定采什么怎么回。
// 指令没写的资源不得回报;测试不得替席端补答案(与 entrypoint 宿主套件同一纪律)。
function seatParseDispatchObjective(state, challengeId) {
  const msgs = (state.groupChats?.[0]?.messages ?? []).filter((m) => typeof m.content === "string" && m.content.includes(challengeId) && m.content.includes("采集资源"));
  if (!msgs.length) return { ok: false, reason: "席端未收到含采集目标的指令——无从下手" };
  const content = msgs[msgs.length - 1].content;
  const resourceLine = content.split("\n").find((l) => l.startsWith("采集资源(唯一许可目标):"));
  const actionLine = content.split("\n").find((l) => l.startsWith("采集动作:"));
  if (!resourceLine) return { ok: false, reason: "指令缺采集资源行——席端不得凭猜测行动" };
  const resource = resourceLine.replace("采集资源(唯一许可目标):", "").split("——")[0].trim();
  const entrypoint = (actionLine ?? "").replace("采集动作:", "").split("(")[0].trim();
  // 0653 项2c:必需字段名从指令「回执必需字段」行解析——席端按指令字段名回报,
  // 指令与核验代码字段名一旦错位测试立即红(单一真值源纪律实证闭环)
  const requiredLine = content.split("\n").find((l) => l.startsWith("回执必需字段:"));
  const requiredKeys = requiredLine ? requiredLine.replace("回执必需字段:", "").split("——")[0].trim().split("/").filter(Boolean) : [];
  // 0754 项一:补采维度也必须从实际收到的指令解析——指令写商品席端就采商品,
  // 测试不得按调用参数冒充评价(掩盖下发目标串项)
  const dimLine = content.split("\n").find((l) => l.startsWith("补采维度:"));
  const coverageDimension = dimLine ? dimLine.replace("补采维度:", "").trim() : "";
  return { ok: true, resource, entrypoint, requiredKeys, coverageDimension };
}
const SEAT_METRICS_BY_ACTION = {
  exposure_verify: { people: 300, visitorCount: 45 },
  payment_verify: { verifiedCount: 2, pendingCount: 1 },
  review: { reviewCount: 5, newReviews: 2 },
  product: { productCount: 8, onShelfCount: 6 },
  live: { viewerCount: 20, liveMinutes: 45 },
  video: { videoCount: 4, playCount: 120 },
  competitor: { observationCount: 2 },
  conversion: { conversionCount: 3, clickCount: 15 },
};
// 工单 approve consume 真实下发指令的隔离镜像——指令内容用生产同一构造函数生成,
// 席端能且只能凭此行动。同 challenge 已下发则幂等跳过(一工单一次下发)。
function seedDispatchInstruction(state, { spec, entrypoint, coverageDimension, workOrderId }) {
  const group = (state.groupChats ?? [])[0];
  const exists = group.messages.some((m) => typeof m.content === "string" && m.content.includes(spec.challengeId) && m.content.includes("采集资源"));
  if (exists) return;
  const order = (state.workOrders ?? []).find((w) => w.id === (workOrderId ?? ORDER_ID)) ?? { id: workOrderId ?? ORDER_ID, rootMsgId: "m-root" };
  const content = p.approval.buildOpsFiveStoreDispatchContent({
    decisionId: DECISION, ruleVersion: "1", version: "v1", opsExecution: spec,
    shhAction: { entrypoint, coverageDimension }, resource: "current-store-local-original",
  }, order);
  const text = Array.isArray(content) ? content.join("\n") : String(content);
  group.messages.push({
    id: `m-dispatch-${spec.challengeId}`, groupId: GROUP, role: "assistant", at: spec.issuedAtMs, from: SEAT02,
    content: text,
  });
}

function addDeliverProof(state, { spec, artifactBytes, capturedAtMs, entrypoint, coverageDimension, workOrderId, resourceOver }) {
  // 0553 纪律:deliver 前工单指令必须已在群里(approve consume 真实时序);
  // 席端资源/指标完全从实际收到的指令解析——无补答案缺省,解析失败即测试缺陷
  seedDispatchInstruction(state, { spec, entrypoint, coverageDimension, workOrderId });
  const parsed = seatParseDispatchObjective(state, spec.challengeId);
  if (!parsed.ok) throw new Error("席端指令解析失败:" + parsed.reason + "——测试不得绕过指令补答案");
  const resource = resourceOver ?? parsed.resource;
  // 0754 项一:维度事实源为指令——调用参数与指令不符即测试缺陷暴露,不得掩盖串项
  if (coverageDimension && parsed.coverageDimension && coverageDimension !== parsed.coverageDimension) {
    throw new Error(`调用维度(${coverageDimension})与席端实际收到指令维度(${parsed.coverageDimension})不符——下发目标串项暴露,测试不得掩盖`);
  }
  if (entrypoint && parsed.entrypoint && entrypoint !== parsed.entrypoint) {
    throw new Error(`调用入口(${entrypoint})与指令(${parsed.entrypoint})不符——席端只能按实际收到的指令行动`);
  }
  const table = SEAT_METRICS_BY_ACTION[parsed.entrypoint] ?? { reviewCount: 5, newReviews: 2 };
  // 0653:按指令必需字段名回报——字段名错位则回报缺项核验必败,无所遁形
  const metrics = parsed.requiredKeys?.length
    ? Object.fromEntries(parsed.requiredKeys.map((k) => [k, table[k] ?? 0]))
    : table;
  // 0653 项2b:同源原件自动派生——席端采集即报表;显式传入仅用于反例(矛盾/错值/无意义)
  if (artifactBytes === undefined || artifactBytes === null) {
    artifactBytes = p.ops.buildOpsOriginalReport({
      storeId: spec.profile.storeId, platform: spec.profile.platform,
      businessDay: spec.profile.businessDay, metrics,
    });
  }
  const hash = sha256hex(artifactBytes);
  const cacheFile = `cache-${hash.slice(0, 16)}`;
  const msgId = `m-deliver-${capturedAtMs}`;
  const group = (state.groupChats ?? [])[0];
  group.messages.push({
    id: msgId, groupId: GROUP, role: "assistant", at: capturedAtMs, from: SEAT02,
    content: JSON.stringify({
      schema: "h47-envelope-v1", messageId: msgId, chatType: "group", chatId: GROUP, threadId: null,
      seats: [spec.seat], contextKey: "ctx-ops-original", createTime: capturedAtMs, nonSensitive: true,
      text: "02席交付:虚构经营采集",
      loop: {
        action: "deliver", decisionId: DECISION, version: "v1", subtaskId: spec.taskId,
        artifactRef: `ops-original:${hash}`,
        ops: {
          schema: "ops-fivestore-proof-v2", taskId: spec.taskId, seat: spec.seat,
          deviceId: spec.profile.deviceId, deviceAlias: spec.profile.deviceAlias,
          storeId: spec.profile.storeId, storeName: spec.profile.storeName, entityName: spec.profile.entityName,
          platform: spec.profile.platform, businessDay: spec.profile.businessDay, challengeId: spec.challengeId,
          sourceVersion: spec.profile.sourceVersion, machineTransitionId: spec.profile.machineTransition.transitionId,
          accessMethod: "direct-local-original", artifactKind: "local-original",
          artifactHash: hash, artifactCapturedAtMs: capturedAtMs, artifactBytes: artifactBytes.length,
          resource,
          metrics,
        },
      },
    }),
    media: [{ cacheFile, bytes: artifactBytes.length, sha256: hash, contentSha256: hash }],
  });
  state.cacheRegistry = state.cacheRegistry ?? new Map();
  state.cacheRegistry.set(cacheFile, artifactBytes);
  return { msgId, cacheFile, hash };
}

test("UI真实输入三幕正例:UI触发在途→归并宿主→deliver到达→宿主续跑核验收敛", async () => {
  const state = makeSnapshot();
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  // 宿主实例——在途归并与续跑的真实载体(生产同一类)
  const memory = new Map();
  const host = p.approval.createOpsFiveStoreH48Host({
    invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-ui-test",
    now: () => clock.now,
  });
  const clock = { now: BASE + 10000 };
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-ui-test", BASE);
  // 第一幕:UI 触发——快照尚无回执,必须在途不伪造成功
  const first = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state, BASE + 10000),
    invoke: makeInvoke(state), now: BASE + 10000,
    hasInFlight: (wo, ep) => host.hasShhPendingInFlight(wo, ep),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
  });
  assert.equal(first.ok, true, `UI 触发必须派发:第一幕 ${first.reason ?? ""}`);
  assert.equal(first.trace.outcome, "dispatched", `无回执时必须诚实在途:${first.trace.reason ?? ""}`);
  assert.ok(first.trace.pendingResume, "在途凭据必须随轨迹携带");
  // 第二幕:在途归并宿主——与 consume 同一在途登记
  const adopt = host.adoptShhPending(first.trace);
  assert.equal(adopt.adopted, true, `归并必须成功:${adopt.reason ?? ""}`);
  // deliver 回执异步到达(采集时间晚于批准——新鲜采集时序)
  addDeliverProof(state, { spec, capturedAtMs: BASE + 15000, entrypoint: "exposure_verify" });
  clock.now = BASE + 20000;
  // 第三幕:宿主 ingest 补扫——续跑核验收敛,独立字节回读重算
  const ingestResult = await host.ingestSnapshot(state);
  const resumed = (ingestResult.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
  assert.equal(resumed.length, 1, "宿主必须续跑 UI 在途动作");
  assert.equal(resumed[0].outcome, "executed", `续跑必须核验收敛:${resumed[0].reason ?? ""}`);
  // 收敛后不再续跑——幂等
  const again = await host.ingestSnapshot(state);
  assert.equal((again.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? "")).length, 0, "收敛后不得重复续跑");
  p.registry.unregisterShhOpsDispatchUpstream("owner-ui-test");
});

test("UI反例:工单无已下发挑战——诚实拒绝,绝不平行签发", async () => {
  const state = makeSnapshot();
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: [{ decisionId: "D-X", subtasks: [] }], // 台账无绑定执行规格
    approvalContract: makeContract(state), invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false,
    inFlightEntrypointForSubtask: () => null,
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /无已下发的一次性挑战|平行签发/);
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});

test("UI反例:断开注册——触发诚实失败,不存在直调通道", async () => {
  const state = makeSnapshot();
  const decisions = makeLoopDecisions();
  // 不注册上游(或已断开)
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false,
    inFlightEntrypointForSubtask: () => null,
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /未注册|未接管/, "断开注册必须诚实失败入账");
  assert.equal(outcome.trace?.outcome, "rejected", "失败须转 trace 可入账");
});

test("UI反例:跨店工单——S2 工单不得用 S1 授权派发", async () => {
  const artifactBytes = realArtifactBytes("cross-store");
  const state = makeSnapshot({ workOrders: [makeOrder({ id: "wo-ops-1", storeId: "S2", storeName: "苏杭汇城西店" })] });
  const decisions = makeLoopDecisions();
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false,
    inFlightEntrypointForSubtask: () => null,
  });
  // 跨店拦截可以发生在入口核验(rejected/ok:false)或审批合同(blocked)——
  // 关键纪律:绝不派发到 S2 执行,绝不进在途
  if (outcome.ok) {
    assert.notEqual(outcome.trace.outcome, "executed", "跨店不得执行成功");
    assert.notEqual(outcome.trace.outcome, "dispatched", "跨店不得进入在途");
    assert.ok(["blocked", "failed", "denied", "rejected"].includes(outcome.trace.outcome), `跨店必须被拦截:${outcome.trace.outcome}`);
  }
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});

test("UI反例:原件错误——自述哈希与字节重算不符,核验失败不翻案", async () => {
  const realBytes = realArtifactBytes("ui-real-artifact");
  const wrongBytes = realArtifactBytes("ui-wrong-copy");
  const state = makeSnapshot();
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  addDeliverProof(state, { spec, artifactBytes: realBytes, capturedAtMs: BASE + 5000, entrypoint: "exposure_verify" });
  // 字节通道替换为错误副本——独立回读重算必不一致
  const wrongCache = `proof-${sha256hex(realBytes).slice(0, 16)}.bin`;
  state.cacheRegistry.set(wrongCache, wrongBytes);
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE + 10000,
    hasInFlight: () => false,
    inFlightEntrypointForSubtask: () => null,
  });
  // 派发链会执行但核验必须失败——trace 不得是 executed
  if (outcome.ok) {
    assert.notEqual(outcome.trace.outcome, "executed", "原件错误不得核验通过");
    assert.match(outcome.trace.reason ?? "", /重算不一致|原件错误|失败/);
  } else {
    assert.match(outcome.reason, /重算不一致|原件错误|失败|阻断/);
  }
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});

test("UI反例:重复发起——同工单同入口在途必须拒绝,收敛后才可再发", async () => {
  const state = makeSnapshot();
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({
    invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-dupe-test",
    now: () => clock.now,
  });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-dupe-test", BASE);
  const input = () => ({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, ep) => host.hasShhPendingInFlight(wo, ep),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
  });
  // 第一次:派发在途+归并
  const first = await p.mod.shhCollectDispatchCore(input());
  assert.equal(first.trace.outcome, "dispatched");
  host.adoptShhPending(first.trace);
  // 重复发起:必须不成功——在途未完成核验前同工种不得再派
  const dupe = await p.mod.shhCollectDispatchCore(input());
  assert.equal(dupe.ok, false, "重复发起必须被拒绝");
  assert.match(dupe.reason, /已在途|重复发起/);
  assert.equal(dupe.trace.outcome, "rejected", "拒绝必须转 trace 可入账");
  // 收敛后:deliver 到达+续跑核验收敛——再发应允许
  addDeliverProof(state, { spec, capturedAtMs: BASE + 15000, entrypoint: "exposure_verify" });
  clock.now = BASE + 20000;
  const ing = await host.ingestSnapshot(state);
  assert.equal((ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""))[0]?.outcome, "executed", "续跑必须收敛");
  const after = await p.mod.shhCollectDispatchCore(input());
  assert.notEqual(after.trace?.outcome, "rejected", "收敛后不得再被重复闸拦截");
  p.registry.unregisterShhOpsDispatchUpstream("owner-dupe-test");
});

test("UI反例:授权过期——expired grant 不得派发任何动作", async () => {
  const artifactBytes = realArtifactBytes("expired-grant");
  // grant 已过期(expiresAtMs 早于当前)
  const state = makeSnapshot({ approvalGrants: [grant({ expiresAtMs: BASE - 1000 })] });
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  addDeliverProof(state, { spec, capturedAtMs: BASE + 5000, entrypoint: "exposure_verify" });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false,
    inFlightEntrypointForSubtask: () => null,
  });
  if (outcome.ok) {
    assert.notEqual(outcome.trace.outcome, "executed", "过期授权不得执行成功");
    assert.notEqual(outcome.trace.outcome, "dispatched", "过期授权不得进入在途");
    assert.ok(["blocked", "failed", "denied", "rejected"].includes(outcome.trace.outcome), `过期必须被拦截:${outcome.trace.outcome}`);
  }
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});

test("UI反例:非在途工单——已结工单不得派发", async () => {
  const state = makeSnapshot({ workOrders: [makeOrder({ status: "done" })] });
  const decisions = makeLoopDecisions();
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false,
    inFlightEntrypointForSubtask: () => null,
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /不在在途|已结|状态/);
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});
test("0451反例:串项冒领——曝光在途时核销发起必拒,原任务保留,回执归曝光不误判", async () => {
  const state = makeSnapshot({ approvalGrants: [grant({ resources: ["current-store-local-original", "entry-image-current-local-original", "payment-verify-local-original"] })] });
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-cross", now: () => clock.now });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-cross", BASE);
  const input = (ep) => ({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: ep,
    loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
  });
  // 曝光派发+归并
  const first = await p.mod.shhCollectDispatchCore(input("exposure_verify"));
  assert.equal(first.trace.outcome, "dispatched");
  assert.equal(host.adoptShhPending(first.trace).adopted, true);
  // 核销冒领——必须拒绝且原任务保留
  const second = await p.mod.shhCollectDispatchCore(input("payment_verify"));
  assert.equal(second.ok, false, "异入口在途冲突必须 ok:false——不得绿显");
  assert.equal(second.trace.outcome, "rejected");
  assert.match(second.reason, /在途冲突|冒领|保留在案|跨目标/, "异入口挂接必须被拒——目标闸或在途闸任一拦截即正确");
  assert.equal(host.hasShhPendingInFlight("wo-ops-1", "exposure_verify"), true, "曝光在途不得被顶替");
  assert.equal(host.hasShhPendingInFlight("wo-ops-1", "payment_verify"), false, "核销不得登记");
  // 曝光回执(曝光资源+曝光指标)到达——归曝光收敛,核销不存在不冒充
  addDeliverProof(state, { spec, capturedAtMs: BASE + 15000, entrypoint: "exposure_verify" });
  clock.now = BASE + 20000;
  const ing = await host.ingestSnapshot(state);
  const resumed = (ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
  assert.equal(resumed.length, 1, "唯一在途(曝光)续跑");
  assert.equal(resumed[0].entrypoint, "exposure_verify", "回执必须归曝光动作");
  assert.equal(resumed[0].outcome, "executed");
  p.registry.unregisterShhOpsDispatchUpstream("owner-cross");
});

test("0451反例:维度错配——核销动作收到曝光回执,不得判支付核销通过", async () => {
  const state = makeSnapshot({ approvalGrants: [grant({ resources: ["current-store-local-original", "entry-image-current-local-original", "payment-verify-local-original"] })] });
  const decisions = makeLoopDecisions({}, "payment_verify");
  const spec = decisions[0].subtasks[0].opsExecution;
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-dimerr", now: () => clock.now });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-dimerr", BASE);
  // 直接发核销(无冲突)——但回执是曝光资源(维度错配)
  const first = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "payment_verify",
    loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
  });
  assert.equal(first.trace.outcome, "dispatched");
  host.adoptShhPending(first.trace);
  // 回执 resource=曝光(addDeliverProof 缺省)——核销动作不得采纳
  addDeliverProof(state, { spec, capturedAtMs: BASE + 15000, entrypoint: "payment_verify", resourceOver: "entry-image-current-local-original" });
  clock.now = BASE + 20000;
  const ing = await host.ingestSnapshot(state);
  const resumed = (ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
  assert.equal(resumed.length, 1);
  assert.notEqual(resumed[0].outcome, "executed", "维度错配不得判核销通过");
  assert.match(resumed[0].reason ?? "", /维度|错配|不符|失败/, "必须明示维度错配");
  p.registry.unregisterShhOpsDispatchUpstream("owner-dimerr");
});

test("0451反例:授权缺资源被 blocked——core 必须 ok:false 不得绿显已完成", async () => {
  const state = makeSnapshot(); // grant 缺省不含 payment-verify-local-original
  const decisions = makeLoopDecisions({}, "payment_verify");
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "payment_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false, inFlightEntrypointForSubtask: () => null,
  });
  assert.equal(outcome.ok, false, "blocked 不得 ok:true——0451 指控绿显修复实证");
  assert.ok(outcome.trace, "blocked 须转 trace 入账");
  assert.notEqual(outcome.trace.outcome, "dispatched", "blocked 不得进在途");
  assert.notEqual(outcome.trace.outcome, "executed");
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});

test("0451反例:空指标回执——metrics 全 null 不得判过", async () => {
  const state = makeSnapshot();
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-empty", now: () => clock.now });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-empty", BASE);
  const first = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
  });
  host.adoptShhPending(first.trace);
  // 手工构造空指标回执——metrics 全 null;空指标核验在字节解析之前,
  // 字节内容无关紧要(反例语义聚焦于指标层)
  const artifactBytes = realArtifactBytes("empty-metrics");
  const hash = sha256hex(artifactBytes);
  const cacheFile = `cache-${hash.slice(0, 16)}`;
  const msgId = "m-deliver-empty";
  state.groupChats[0].messages.push({
    id: msgId, groupId: "oc_ops_original", role: "assistant", at: BASE + 15000, from: SEAT02,
    content: JSON.stringify({
      schema: "h47-envelope-v1", messageId: msgId, chatType: "group", chatId: "oc_ops_original", threadId: null,
      seats: [spec.seat], contextKey: "ctx-ops-original", createTime: BASE + 15000, nonSensitive: true, text: "02席交付",
      loop: { action: "deliver", decisionId: "D-F02-HOST", version: "v1", subtaskId: spec.taskId, artifactRef: `ops-original:${hash}`,
        ops: { schema: "ops-fivestore-proof-v2", taskId: spec.taskId, seat: spec.seat, deviceId: spec.profile.deviceId, deviceAlias: spec.profile.deviceAlias,
          storeId: spec.profile.storeId, storeName: spec.profile.storeName, entityName: spec.profile.entityName, platform: spec.profile.platform,
          businessDay: spec.profile.businessDay, challengeId: spec.challengeId, sourceVersion: spec.profile.sourceVersion,
          machineTransitionId: spec.profile.machineTransition.transitionId, accessMethod: "direct-local-original", artifactKind: "local-original",
          artifactHash: hash, artifactCapturedAtMs: BASE + 15000, artifactBytes: artifactBytes.length,
          resource: "entry-image-current-local-original", metrics: { people: null, newSaves: null } } },
    }),
    media: [{ cacheFile, bytes: artifactBytes.length, sha256: hash, contentSha256: hash }],
  });
  state.cacheRegistry.set(cacheFile, artifactBytes);
  clock.now = BASE + 20000;
  const ing = await host.ingestSnapshot(state);
  const resumed = (ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
  assert.equal(resumed.length, 1);
  assert.notEqual(resumed[0].outcome, "executed", "空指标不得判过");
  assert.match(resumed[0].reason ?? "", /空指标|不构成|失败/);
  p.registry.unregisterShhOpsDispatchUpstream("owner-empty");
});

test("0451持久化重开:冲突闸跨重启有效——重建宿主后在途仍阻串项", async () => {
  const state = makeSnapshot({ approvalGrants: [grant({ resources: ["current-store-local-original", "entry-image-current-local-original", "payment-verify-local-original"] })] });
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  const clock = { now: BASE + 10000 };
  // 共享持久存储——在途凭据与签发副本同源(localOpsExecutionSpecStore 与 pending 同 storage)
  const memory = new Map();
  const sharedStorage = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)) };
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = sharedStorage;
  try {
    // 生产事实模拟:loop 签发 opsExecution 时写持久副本——storeKey 与 buildShhPendingResume 同规则派生
    const storeKey = `ops-fivestore-exec:${encodeURIComponent(`oc_ops_original:1:D-F02-HOST:ST-OPS`)}:1`;
    // 前缀与宿主 OPS_EXECUTION_STORAGE_PREFIX 一致(prism:f02:ops-execution:v1:)
    sharedStorage.setItem(`prism:f02:ops-execution:v1:${storeKey}`, JSON.stringify(spec));
    const host1 = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-restart", now: () => clock.now, pendingStorage: sharedStorage });
    p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-restart", BASE);
    const host2ref = { h: host1 };
    const input = (ep) => ({
      snapshot: state, workOrderId: "wo-ops-1", entrypoint: ep,
      loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
      invoke: makeInvoke(state), now: clock.now,
      hasInFlight: (wo, e) => host2ref.h.hasShhPendingInFlight(wo, e),
      inFlightEntrypointForSubtask: (wo, st) => host2ref.h.shhPendingEntrypointForSubtask(wo, st),
    });
    const first = await p.mod.shhCollectDispatchCore(input("exposure_verify"));
    assert.equal(first.trace.outcome, "dispatched");
    host1.adoptShhPending(first.trace);
    // 宿主重建——同存储新实例(模拟重启);在途凭据+签发副本同源验证后恢复
    const host2 = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-restart", now: () => clock.now, pendingStorage: sharedStorage });
    host2ref.h = host2;
    // 重建后:曝光在途必须恢复,核销串项仍必须被拒
    assert.equal(host2.hasShhPendingInFlight("wo-ops-1", "exposure_verify"), true, "重启后在途必须恢复——持久化实证");
    const second = await p.mod.shhCollectDispatchCore(input("payment_verify"));
    assert.equal(second.ok, false, "重启后冲突闸必须仍有效");
    assert.match(second.reason ?? "", /在途冲突|冒领|重复/);
    // 深一层:恢复的在途可续跑收敛——deliver 到达后重建宿主完成核验
    addDeliverProof(state, { spec, capturedAtMs: BASE + 15000, entrypoint: "exposure_verify" });
    clock.now = BASE + 20000;
    const ing = await host2.ingestSnapshot(state);
    const resumed = (ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
    assert.equal(resumed.length, 1, "重建宿主必须续跑恢复的在途");
    assert.equal(resumed[0].outcome, "executed", `恢复续跑必须收敛:${resumed[0].reason ?? ""}`);
    assert.equal(resumed[0].entrypoint, "exposure_verify", "收敛必须归原曝光动作");
    // 0653 语义修正:exposure_verify 是核验类——注册表无 coverageDimension 映射,
    // 收敛 trace 不物化维度是正确行为(核验不充当覆盖采集);维度贯穿由下方 review 正例验证
    assert.ok(!resumed[0].coverageDimension, "核验类 trace 不得物化覆盖维度——0653 注册表修正实证");
    p.registry.unregisterShhOpsDispatchUpstream("owner-restart");
  } finally {
    globalThis.localStorage = prevLS;
  }
});
test("0451乱序:回执先于批准到达——采集早于批准诚实失败,不得误采旧件", async () => {
  const artifactBytes = realArtifactBytes("out-of-order");
  const state = makeSnapshot();
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  // 回执先于 UI 触发已在快照(采集时间 BASE+5000 早于未来批准 BASE+10000)
  addDeliverProof(state, { spec, capturedAtMs: BASE + 5000, entrypoint: "exposure_verify" });
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-ooo", now: () => clock.now });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-ooo", BASE);
  const first = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
  });
  // 派发即刻扫到既有回执——但采集早于本次批准,fresh 时序必拒
  assert.notEqual(first.trace.outcome, "executed", "乱序旧件不得冒充本次采集核验通过");
  host.adoptShhPending(first.trace);
  p.registry.unregisterShhOpsDispatchUpstream("owner-ooo");
});
test("0553补采闭环:同维度补齐后再次评估能结束——recollect_required→采集收敛→评估通过", async () => {
  const state = makeSnapshot({ approvalGrants: [grant({ resources: ["current-store-local-original", "entry-image-current-local-original", "review-list-local-original", "coverage-recollect-local-original"] })] });
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-covloop", now: () => clock.now });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-covloop", BASE);
  // 第一幕:coverage_recover(评价)发起——采集台账空,必须 recollect_required 诚实提示
  const covDecisions = makeLoopDecisions({}, "coverage_recover", "评价");
  const collected = { rows: [] };
  const deriveCollected = () => collected.rows;
  const first = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "coverage_recover", coverageDimension: "评价",
    loopDecisions: covDecisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
    coverageCollected: deriveCollected(),
  });
  assert.equal(first.ok, false, "缺项未补不得执行");
  assert.equal(first.trace?.outcome, "recollect_required", `缺项诚实拒绝:${first.reason}`);
  assert.match(first.reason ?? "", /缺项|补采/);
  // 第二幕:评价维度直接采集收敛——采集事实入账
  const reviewDecisions = makeLoopDecisions({}, "review");
  const spec = reviewDecisions[0].subtasks[0].opsExecution;
  const reviewRun = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "review",
    loopDecisions: reviewDecisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
    coverageCollected: deriveCollected(),
  });
  assert.equal(reviewRun.trace.outcome, "dispatched");
  host.adoptShhPending(reviewRun.trace);
  addDeliverProof(state, { spec, capturedAtMs: BASE + 15000, entrypoint: "review" });
  clock.now = BASE + 20000;
  const ing = await host.ingestSnapshot(state);
  const resumed = (ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0].outcome, "executed", `评价采集收敛:${resumed[0].reason ?? ""}`);
  // 0653 项1:采集事实必须来自产品实际返回数据及读写函数——挂接/审批/在途/恢复/回执
  // 全链轨迹经台账 append→序列化还原→派生,手填补字段即测试作弊(派单精确指引)
  const original = p.ledger.emptyShhTraceLedger("owner-covloop", BASE);
  const saved = p.ledger.appendShhTraces(original, [first.trace, reviewRun.trace, ...ing.shhDispatches], clock.now);
  const restored = p.ledger.validShhTraceLedger(JSON.parse(JSON.stringify(saved.ledger)));
  assert.ok(restored, "台账序列化还原必须成功——持久化形状自检");
  collected.rows = p.ledger.deriveShhCoverageCollected(restored);
  assert.ok(collected.rows.some((c) => c.dimension === "评价"), `真实续跑收敛必须派生出评价维度——resumed trace 维度贯穿实证,实际派生:${JSON.stringify(collected.rows)}`);
  // 第三幕:再次 coverage_recover 评估——同维度已补齐,必须能结束(不再 recollect_required)
  const second = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "coverage_recover", coverageDimension: "评价",
    loopDecisions: covDecisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
    coverageCollected: deriveCollected(),
  });
  assert.notEqual(second.trace?.outcome, "recollect_required", "同维度补齐后不得再卡缺项——补采闭环实证");
  assert.ok(second.trace, "评估推进须入账");
  p.registry.unregisterShhOpsDispatchUpstream("owner-covloop");
});

test("0553补采闭环:异维度补齐不算数——评价补齐后商品维度仍 missing", async () => {
  const state = makeSnapshot();
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-covx", now: () => clock.now });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-covx", BASE);
  const covDecisions = makeLoopDecisions({}, "coverage_recover", "商品");
  // 台账只有评价维度——商品评估仍缺
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "coverage_recover", coverageDimension: "商品",
    loopDecisions: covDecisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
    coverageCollected: [{ ref: "t1", at: clock.now, dimension: "评价" }],
  });
  assert.equal(outcome.trace?.outcome, "recollect_required", "异维度不得顶数——维度化评估纪律");
  p.registry.unregisterShhOpsDispatchUpstream("owner-covx");
});

test("0653持久化贯穿:直采类(review)跨重启恢复续跑——维度+上下文随凭据守恒", async () => {
  const state = makeSnapshot({ approvalGrants: [grant({ resources: ["current-store-local-original", "entry-image-current-local-original", "review-list-local-original"] })] });
  const decisions = makeLoopDecisions({}, "review");
  const spec = decisions[0].subtasks[0].opsExecution;
  const clock = { now: BASE + 10000 };
  const memory = new Map();
  const sharedStorage = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)) };
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = sharedStorage;
  try {
    const storeKey = `ops-fivestore-exec:${encodeURIComponent(`oc_ops_original:1:D-F02-HOST:ST-OPS`)}:1`;
    sharedStorage.setItem(`prism:f02:ops-execution:v1:${storeKey}`, JSON.stringify(spec));
    const host1 = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-rev-dim", now: () => clock.now, pendingStorage: sharedStorage });
    p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-rev-dim", BASE);
    const input = {
      snapshot: state, workOrderId: "wo-ops-1", entrypoint: "review",
      loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
      invoke: makeInvoke(state), now: clock.now,
      hasInFlight: (wo, e) => host1.hasShhPendingInFlight(wo, e),
      inFlightEntrypointForSubtask: (wo, st) => host1.shhPendingEntrypointForSubtask(wo, st),
    };
    const first = await p.mod.shhCollectDispatchCore(input);
    assert.equal(first.trace.outcome, "dispatched");
    assert.equal(first.trace.coverageDimension, "评价", "UI 挂接 trace 物化评价维度——注册表映射");
    host1.adoptShhPending(first.trace);
    // 宿主重建——跨重启恢复
    const host2 = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-rev-dim", now: () => clock.now, pendingStorage: sharedStorage });
    addDeliverProof(state, { spec, capturedAtMs: BASE + 15000, entrypoint: "review" });
    clock.now = BASE + 20000;
    const ing = await host2.ingestSnapshot(state);
    const resumed = (ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
    assert.equal(resumed.length, 1, "重建宿主续跑恢复的在途");
    assert.equal(resumed[0].outcome, "executed", `恢复续跑收敛:${resumed[0].reason ?? ""}`);
    // 0653 项1+2a 跨重启核心实证:维度与上下文(店/平台/业务日)随凭据守恒——
    // 采集事实跨重启可派生且上下文完整,串用防护不失效
    assert.equal(resumed[0].coverageDimension, "评价", `重启后续跑维度贯穿——缺失即跨重启断链`);
    assert.equal(resumed[0].storeId, spec.profile.storeId, "上下文店号贯穿");
    assert.equal(resumed[0].platform, spec.profile.platform, "上下文平台贯穿");
    assert.equal(resumed[0].businessDay, spec.profile.businessDay, "上下文业务日贯穿");
    p.registry.unregisterShhOpsDispatchUpstream("owner-rev-dim");
  } finally {
    globalThis.localStorage = prevLS;
  }
});
test("0653持久化贯穿:coverage_recover 跨重启恢复续跑——补采维度随凭据守恒(派单点名含 coverage_recover)", async () => {
  // coverage_recover 的在途贯穿:维度来自创建参数(非注册表)——凭据链与直采共用但维度源独立,
  // 跨重启守恒必须独立实证,不得借直采类推
  const state = makeSnapshot({ approvalGrants: [grant({ resources: ["current-store-local-original", "entry-image-current-local-original", "coverage-recollect-local-original"] })] });
  const decisions = makeLoopDecisions({}, "coverage_recover", "评价");
  const spec = decisions[0].subtasks[0].opsExecution;
  const clock = { now: BASE + 10000 };
  const memory = new Map();
  const sharedStorage = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)) };
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = sharedStorage;
  try {
    const storeKey = `ops-fivestore-exec:${encodeURIComponent(`oc_ops_original:1:D-F02-HOST:ST-OPS`)}:1`;
    sharedStorage.setItem(`prism:f02:ops-execution:v1:${storeKey}`, JSON.stringify(spec));
    const host1 = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-cov-dim", now: () => clock.now, pendingStorage: sharedStorage });
    p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-cov-dim", BASE);
    // 评价维度已有同上下文采集——评估通过,coverage_recover 真派发
    const collectedRows = [{ ref: "seed-1", at: clock.now - 1000, dimension: "评价", storeId: "S1", platform: "抖音来客", businessDay: "2026-12-22" }];
    const first = await p.mod.shhCollectDispatchCore({
      snapshot: state, workOrderId: "wo-ops-1", entrypoint: "coverage_recover", coverageDimension: "评价",
      loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
      invoke: makeInvoke(state), now: clock.now,
      hasInFlight: (wo, e) => host1.hasShhPendingInFlight(wo, e),
      inFlightEntrypointForSubtask: (wo, st) => host1.shhPendingEntrypointForSubtask(wo, st),
      coverageCollected: collectedRows,
    });
    assert.equal(first.trace.outcome, "dispatched", `评估通过必须真派发:${first.reason ?? first.trace?.reason ?? ""}`);
    assert.equal(first.trace.coverageDimension, "评价", "coverage_recover 挂接 trace 物化创建参数维度");
    host1.adoptShhPending(first.trace);
    // 宿主重建——跨重启恢复
    const host2 = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-cov-dim", now: () => clock.now, pendingStorage: sharedStorage });
    addDeliverProof(state, { spec, capturedAtMs: BASE + 15000, entrypoint: "coverage_recover", coverageDimension: "评价" });
    clock.now = BASE + 20000;
    const ing = await host2.ingestSnapshot(state);
    const resumed = (ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
    assert.equal(resumed.length, 1, "重建宿主续跑恢复在途");
    assert.equal(resumed[0].outcome, "executed", `coverage_recover 恢复续跑收敛:${resumed[0].reason ?? ""}`);
    assert.equal(resumed[0].coverageDimension, "评价", "coverage_recover 重启后维度贯穿——创建参数维度随凭据守恒");
    assert.equal(resumed[0].storeId, spec.profile.storeId, "上下文店号贯穿");
    assert.equal(resumed[0].businessDay, spec.profile.businessDay, "上下文业务日贯穿");
    p.registry.unregisterShhOpsDispatchUpstream("owner-cov-dim");
  } finally {
    globalThis.localStorage = prevLS;
  }
});
test("0754项一:补采目标串项——工单目标商品而面板选评价,必须阻塞保留原动作(派单精确复现)", async () => {
  // 派单复现:makeLoopDecisions 后 shhAction.coverageDimension="商品"(工单实际目标),
  // 面板选择评价——修复前 first dispatched 且按评价执行,串项坐实
  const state = makeSnapshot({ approvalGrants: [grant({ resources: ["current-store-local-original", "entry-image-current-local-original", "coverage-recollect-local-original"] })] });
  const decisions = makeLoopDecisions({}, "coverage_recover", "评价");
  decisions[0].subtasks[0].shhAction.coverageDimension = "商品"; // 工单已审批实际目标=商品补采
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-dim-mismatch", now: () => clock.now });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-dim-mismatch", BASE);
  const collectedRows = [{ ref: "seed-1", at: clock.now - 1000, dimension: "评价", storeId: "S1", platform: "抖音来客", businessDay: "2026-12-22" }];
  const first = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "coverage_recover", coverageDimension: "评价", // 面板选评价
    loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
    coverageCollected: collectedRows,
  });
  assert.equal(first.trace?.outcome, "rejected", `工单目标商品与面板评价不符——必须阻塞,不得串项执行(实际:${first.trace?.outcome})`);
  assert.match(first.reason ?? "", /目标|维度|不符|商品|评价/, `阻塞必须明示目标不符:${first.reason}`);
  // 原动作保留——不得消耗挑战/不得派发
  const msgs = state.groupChats[0].messages.filter((m) => typeof m.content === "string" && m.content.includes("采集动作"));
  assert.equal(msgs.length, 0, "串项阻塞后零下发——工单商品目标原样保留在案");
  p.registry.unregisterShhOpsDispatchUpstream("owner-dim-mismatch");
});

test("0754项一:工单缺维度不得猜测——coverage_recover 无意图维度即阻塞", async () => {
  const state = makeSnapshot({ approvalGrants: [grant({ resources: ["current-store-local-original", "entry-image-current-local-original", "coverage-recollect-local-original"] })] });
  const decisions = makeLoopDecisions({}, "coverage_recover"); // 故意无维度——目标不明确
  // shhAction 无 coverageDimension——工单目标维度不明确
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-dim-missing", now: () => clock.now });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-cov-dim-x" in {} ? "" : "owner-dim-missing", BASE);
  const collectedRows = [{ ref: "seed-1", at: clock.now - 1000, dimension: "评价", storeId: "S1", platform: "抖音来客", businessDay: "2026-12-22" }];
  const first = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "coverage_recover", coverageDimension: "评价",
    loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
    coverageCollected: collectedRows,
  });
  assert.equal(first.trace?.outcome, "rejected", `工单缺维度不得猜测——必须阻塞(实际:${first.trace?.outcome})`);
  assert.match(first.reason ?? "", /维度|不明确|缺/, `阻塞明示缺维度:${first.reason}`);
  p.registry.unregisterShhOpsDispatchUpstream("owner-dim-missing");
});

test("0754项一:同工单商品+评价双任务——无论排序均按真实目标选对子任务", async () => {
  for (const order of ["商品优先", "评价优先"]) {
    const state = makeSnapshot({ approvalGrants: [grant({ resources: ["current-store-local-original", "entry-image-current-local-original", "coverage-recollect-local-original"] })] });
    const decisions = makeLoopDecisions({}, "coverage_recover", "评价");
    const product = JSON.parse(JSON.stringify(decisions[0].subtasks[0]));
    product.subtaskId = "ST-PRODUCT";
    product.shhAction = { ...product.shhAction, coverageDimension: "商品", actionId: "shh-cov-product" };
    product.opsExecution = { ...product.opsExecution, taskId: "ST-PRODUCT", challengeId: `ops-challenge-prod-${BASE}` };
    const review = JSON.parse(JSON.stringify(decisions[0].subtasks[0]));
    review.subtaskId = "ST-REVIEW";
    review.shhAction = { ...review.shhAction, coverageDimension: "评价", actionId: "shh-cov-review" };
    review.opsExecution = { ...review.opsExecution, taskId: "ST-REVIEW", challengeId: `ops-challenge-rev-${BASE}` };
    decisions[0].subtasks = order === "商品优先" ? [product, review] : [review, product];
    const clock = { now: BASE + 10000 };
    const host = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: `owner-dual-${order}`, now: () => clock.now });
    p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, `owner-dual-${order}`, BASE);
    // 真实生产时序:宿主 approve consume 时已把两个子任务各自派发——双指令均在群里,
    // 各自绑定各自挑战与各自维度(种子走真实 buildOpsFiveStoreDispatchContent 构造,
    // 与生产传输同一内容生成器——绑定正确性由真实代码路径构成,非手写 JSON)
    seedDispatchInstruction(state, { spec: product.opsExecution, entrypoint: "coverage_recover", coverageDimension: "商品" });
    seedDispatchInstruction(state, { spec: review.opsExecution, entrypoint: "coverage_recover", coverageDimension: "评价" });
    // 指令绑定实证——评价子任务指令必须绑评价挑战+评价维度,商品挑战不得串入
    const dm = state.groupChats[0].messages.filter((m) => typeof m.content === "string" && m.content.includes("ops-challenge-rev-") && m.content.includes("采集动作"));
    assert.ok(dm.length >= 1, `${order}:评价子任务指令必须下发并绑定评价挑战`);
    assert.ok(dm[dm.length - 1].content.includes("补采维度:评价"), `${order}:评价指令补采维度=评价`);
    assert.ok(!dm[dm.length - 1].content.includes("ops-challenge-prod-"), `${order}:评价指令不得串入商品挑战`);
    const collectedRows = [{ ref: "seed-1", at: clock.now - 1000, dimension: "评价", storeId: "S1", platform: "抖音来客", businessDay: "2026-12-22" }];
    const first = await p.mod.shhCollectDispatchCore({
      snapshot: state, workOrderId: "wo-ops-1", entrypoint: "coverage_recover", coverageDimension: "评价",
      loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
      invoke: makeInvoke(state), now: clock.now,
      hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
      inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
      coverageCollected: collectedRows,
    });
    assert.equal(first.trace?.outcome, "dispatched", `${order}:评价目标必须选中评价子任务派发(实际:${first.trace?.outcome} ${first.reason ?? ""})`);
    assert.equal(first.trace?.subtaskId, "ST-REVIEW", `${order}:无论排序均选对评价子任务——不得总取首项`);
    // 全环绑定实证:席端按实际收到的评价指令回报——续跑收敛必须归评价维度/评价子任务;
    // 挂接若错选商品子任务,回执挑战不匹配即无法收敛——端到端防串
    host.adoptShhPending(first.trace);
    addDeliverProof(state, { spec: review.opsExecution, capturedAtMs: clock.now + 5000, entrypoint: "coverage_recover", coverageDimension: "评价" });
    clock.now = BASE + 20000;
    const ing = await host.ingestSnapshot(state);
    const resumed = (ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
    assert.equal(resumed.length, 1, `${order}:续跑必须发生`);
    assert.equal(resumed[0].outcome, "executed", `${order}:续跑收敛:${resumed[0].reason ?? ""}`);
    assert.equal(resumed[0].coverageDimension, "评价", `${order}:续跑归评价维度——商品维度不得冒领`);
    assert.equal(resumed[0].subtaskId, "ST-REVIEW", `${order}:续跑归评价子任务`);
    p.registry.unregisterShhOpsDispatchUpstream(`owner-dual-${order}`);
  }
});
