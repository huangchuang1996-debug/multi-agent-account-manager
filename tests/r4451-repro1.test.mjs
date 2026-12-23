/** 0451 项1 复现:串项覆盖+错判通过+blocked绿显 */
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createHash } from "node:crypto";

const entry = 'export * as mod from "./src/prism-shh-collect-dispatch";export * as registry from "./src/prism-shh-ops-registry";export * as approval from "./src/prism-ops-fivestore-host";';
const bundleResult = await build({ stdin: { contents: entry, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm", logLevel: "silent" });
const p = await import("data:text/javascript;base64," + Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const GROUP = "oc_ops_original";
const BASE = Date.parse("2026-12-22T20:00:00+08:00");
const DECISION = "D-F02-HOST";
const ORDER_ID = "wo-ops-1";
const SEAT02 = { providerId: "muse", uuid: "u-02" };
const SEAT03 = { providerId: "muse", uuid: "u-03" };
const SWITCH = BASE - 86400000;

function realArtifactBytes(seed) { return Buffer.concat(Array.from({ length: 4 }, (_, i) => createHash("sha256").update(`${seed}#${i}`).digest())); }
function sha256hex(buf) { return createHash("sha256").update(buf).digest("hex"); }
function makeContract(state, nowMs = BASE) { return p.approval.createOpsFiveStoreApproval({ getSnapshot: () => state, now: () => nowMs, getOpsTasks: () => [] }); }
function grant(over = {}) {
  return {
    id: "grant-ops-1", decisionId: DECISION, ruleVersion: "1", workOrderId: ORDER_ID, subtaskId: "", groupId: GROUP,
    seatId: "ops-executor", account: SEAT02, accountAlias: "02 · 按店经营", storeId: "S1", platform: "抖音来客",
    tools: ["desktop_ui_tree"], resources: ["current-store-local-original", "entry-image-current-local-original"], actions: ["read"],
    publishAllowed: false, externalSendAllowed: false, validFromMs: BASE - 1000, expiresAtMs: BASE + 3600000,
    maxActions: 4, usedActions: 0, status: "active", createdBy: "owner", createdAtMs: BASE - 1000, updatedAtMs: BASE - 1000,
    revokedAtMs: 0, revokeReason: "", handoffs: [], workEpoch: "m-root", ...over,
  };
}
function seatView(account, seat, hostDeviceId) {
  return { account, alias: `${seat} · 按店经营`, available: true, positions: ["ops-executor"], memberNames: [`${seat}席`], hostDeviceId, hostDeviceName: "五店机", updatedAtMs: BASE - 1000, hostOnline: true, lastSeenAgoMs: 1000 };
}
function machineTransition(over = {}) {
  return {
    schema: "ops-fivestore-machine-transition-v1", transitionId: "h02-host-handoff", verificationStatus: "verified",
    effectiveAtMs: SWITCH, verifiedAtMs: SWITCH + 60000, evidenceRef: "offline-host-handoff#switch",
    legacy: { machineId: "084", label: "原机084", hostDeviceIds: ["084"], hostDeviceNames: ["原机084"] },
    next: { machineId: "Lenovo", label: "Lenovo五店机", hostDeviceIds: ["lenovo", "win-dev-5"], hostDeviceNames: ["Lenovo", "Lenovo五店机"] }, ...over,
  };
}
function profile(platform = "抖音来客", over = {}) {
  return { schema: "ops-fivestore-profile-v2", storeId: "S1", storeName: "苏杭汇", entityName: "昆山首创奥特莱斯店", platform, businessDay: "2026-12-22", deviceId: "Lenovo", deviceAlias: "Lenovo五店机", machineTransition: machineTransition(), sourceVersion: "laike-2026-12-22-r1", ...over };
}
function makeOrder(over = {}) {
  return {
    id: ORDER_ID, dedupeKey: "dk-1", title: "苏杭汇曝光采集", content: "采集曝光", sourceKind: "group", groupId: GROUP, account: SEAT02,
    status: "in_progress", workflowMode: "ops", rootMsgId: "m-root", decisionId: DECISION, ruleVersion: "1", storeId: "S1", storeName: "苏杭汇",
    platform: "抖音来客", lastError: null, position: "ops-executor", createdAtMs: BASE - 3600000, updatedAtMs: BASE - 1000, workEpoch: "m-root", ...over,
  };
}
function makeSnapshot(over = {}) {
  return {
    platform: "macos", localDeviceId: "mac-main", localDeviceName: "Mac 主控", settings: { teamModeEnabled: false },
    accounts: [], cueDirectChats: [], workOrders: [makeOrder()], approvalGrants: [grant()],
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
function makeLoopDecisions(over = {}) {
  const prof = profile();
  return [{
    decisionId: DECISION,
    subtasks: [{
      subtaskId: "ST-OPS", workOrderId: ORDER_ID, seat: "02", tool: "desktop_ui_tree",
      opsExecution: {
        schema: "ops-fivestore-execution-v2", taskId: "ST-OPS", ruleVersion: "1", seat: "02", challengeId: `ops-challenge-${BASE}`,
        profile: prof, readOnlyTools: ["desktop_ui_tree"], artifactRefScheme: "ops-original",
        issuedAtMs: BASE - 60000, expiresAtMs: BASE + 540000, ...over,
      },
    }],
  }];
}
function makeInvoke(state) {
  state.cacheRegistry = state.cacheRegistry ?? new Map();
  return async function invoke(cmd, args = {}) {
    if (cmd === "load_cached_media") {
      const bytes = state.cacheRegistry.get(args.cacheFile);
      if (!bytes) throw new Error("媒体缓存不存在");
      return { filename: args.cacheFile, mimeType: "application/octet-stream", sizeBytes: bytes.length, dataBase64: Buffer.from(bytes).toString("base64") };
    }
    return { ok: true };
  };
}
function addDeliverProof(state, { spec, artifactBytes, capturedAtMs }) {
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
        action: "deliver", decisionId: DECISION, version: "v1", subtaskId: spec.taskId, artifactRef: `ops-original:${hash}`,
        ops: {
          schema: "ops-fivestore-proof-v2", taskId: spec.taskId, seat: spec.seat, deviceId: spec.profile.deviceId, deviceAlias: spec.profile.deviceAlias,
          storeId: spec.profile.storeId, storeName: spec.profile.storeName, entityName: spec.profile.entityName, platform: spec.profile.platform,
          businessDay: spec.profile.businessDay, challengeId: spec.challengeId, sourceVersion: spec.profile.sourceVersion,
          machineTransitionId: spec.profile.machineTransition.transitionId, accessMethod: "direct-local-original", artifactKind: "local-original",
          artifactHash: hash, artifactCapturedAtMs: capturedAtMs, artifactBytes: artifactBytes.length,
          resource: "entry-image-current-local-original",
          metrics: { people: 3, newSaves: 1, newReviews: 2 },
        },
      },
    }),
    media: [{ cacheFile, bytes: artifactBytes.length, sha256: hash, contentSha256: hash }],
  });
  state.cacheRegistry = state.cacheRegistry ?? new Map();
  state.cacheRegistry.set(cacheFile, artifactBytes);
  return { msgId, cacheFile, hash };
}

test("0451复现:串项覆盖——曝光在途被核销冒领,曝光消失核销误判通过", async () => {
  const artifactBytes = realArtifactBytes("cross-entry-proof");
  // grant.resources 加 payment-verify(派单场景)
  const state = makeSnapshot({ approvalGrants: [grant({ resources: ["current-store-local-original", "entry-image-current-local-original", "payment-verify-local-original"] })] });
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({ invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-repro", now: () => clock.now });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-repro", BASE);
  const input = (ep) => ({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: ep,
    loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, e) => host.hasShhPendingInFlight(wo, e),
    inFlightEntrypointForSubtask: (wo, st) => host.shhPendingEntrypointForSubtask(wo, st),
  });
  // 1. exposure_verify 派发+adopt
  const first = await p.mod.shhCollectDispatchCore(input("exposure_verify"));
  console.log("first outcome:", first.trace?.outcome);
  const adopt1 = host.adoptShhPending(first.trace);
  console.log("adopt1:", adopt1.adopted, "key:", adopt1.key);
  console.log("曝光在途查询(第一次后):", host.hasShhPendingInFlight("wo-ops-1", "exposure_verify"));
  // 2. 不等回执,同工单同授权再 payment_verify+adopt
  const second = await p.mod.shhCollectDispatchCore(input("payment_verify"));
  console.log("second outcome:", second.trace?.outcome, "ok:", second.ok, "reason:", second.reason ?? second.trace?.reason);
  const adopt2 = host.adoptShhPending(second.trace ?? {});
  console.log("adopt2:", adopt2.adopted, "key:", adopt2.key);
  // 派单指控:曝光在途 true→false(被覆盖)
  console.log("曝光在途查询(第二次后):", host.hasShhPendingInFlight("wo-ops-1", "exposure_verify"), "——派单指控:变 false");
  console.log("核销在途查询(第二次后):", host.hasShhPendingInFlight("wo-ops-1", "payment_verify"));
  // 3. deliver 回执(metrics 仅曝光指标)到达
  addDeliverProof(state, { spec, artifactBytes, capturedAtMs: BASE + 15000 });
  clock.now = BASE + 20000;
  const ing = await host.ingestSnapshot(state);
  const resumed = (ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
  for (const t of resumed) console.log("续跑:", t.entrypoint, t.outcome, (t.reason ?? "").slice(0, 80));
  console.log("——派单指控:payment_verify executed+复盘完成,曝光消失(不派出不收敛)");
  p.registry.unregisterShhOpsDispatchUpstream("owner-repro");
});
