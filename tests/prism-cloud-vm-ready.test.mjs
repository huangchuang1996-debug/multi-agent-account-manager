import {test} from "node:test";
import assert from "node:assert/strict";
import {
  evaluateCloudVmReady,
  evaluateOnlineSession,
  REPLAY_QUEUE_SAMPLE_MS,
  ONLINE_DURATION_SAMPLE_MS,
} from "../src/prism-cloud-vm-ready.ts";

const env = {
  alias: "env-suhang-a",
  persistentId: "persist-suhang-0001",
  brand: "苏杭汇",
  reviewStatus: "verified",
  verifiedAt: 1,
  platformStates: {"抖音来客": "authenticated"},
  currentMerchant: "苏杭汇(昆山首创奥特莱斯店)",
};

function readyObs(extra = {}) {
  return {
    hostId: "01",
    targetStore: "苏杭汇（昆山首创奥特莱斯店）",
    platform: "抖音来客",
    environment: env,
    resources: {availableMb: 2048, commitHeadroomMb: 4096, occupiedByOther: false},
    desktop: {paintReady: true, windowPresent: true, focusedAlias: env.alias, userActive: false},
    authorization: {purpose: "读取同店日报", deviceId: "01", grantActive: true, grantRevoked: false, platformState: "authenticated"},
    sameStoreRead: {currentMerchant: env.currentMerchant, readOk: true},
    handoff: {uniqueHolder: "01", expectedHolder: "01", generation: 3, expectedGeneration: 3, previousReleased: true, complete: true},
    ...extra,
  };
}

test("五门全部通过才判定云机就绪", () => {
  const result = evaluateCloudVmReady(readyObs());
  assert.equal(result.ready, true);
  assert.deepEqual(result.blockers, []);
  for (const gate of ["resources", "desktop", "authorization", "sameStoreRead", "handoff"]) {
    assert.equal(result.gates[gate].ok, true, gate);
  }
});

test("资源不足、桌面未绘、授权缺失、异店读取、交接未完成分别阻断", () => {
  const cases = [
    ["resources", readyObs({resources: {availableMb: 1024, commitHeadroomMb: 4096}})],
    ["desktop", readyObs({desktop: {paintReady: false, windowPresent: true, focusedAlias: env.alias}})],
    ["authorization", readyObs({authorization: {purpose: "读取同店日报", deviceId: "01", grantActive: false, platformState: "authenticated"}})],
    ["sameStoreRead", readyObs({sameStoreRead: {currentMerchant: "江南公社", readOk: true}})],
    ["handoff", readyObs({handoff: {uniqueHolder: "01", expectedHolder: "01", generation: 3, expectedGeneration: 3, previousReleased: false, complete: false}})],
  ];
  for (const [gate, obs] of cases) {
    const result = evaluateCloudVmReady(obs);
    assert.equal(result.ready, false, gate);
    assert.equal(result.gates[gate].ok, false, gate);
    assert.ok(result.blockers.some(item => item.gate === gate), gate);
  }
});

test("成员 VM 拼入桌面协议不得判定桌面就绪", () => {
  const result = evaluateCloudVmReady(readyObs({
    desktop: {paintReady: true, windowPresent: true, focusedAlias: env.alias, memberVmMixedIntoDesktop: true},
  }));
  assert.equal(result.ready, false);
  assert.match(result.gates.desktop.reason, /成员 VM/);
});

test("重放排队超过 37 分钟且仍在线时允许重放，不按时钟断开", () => {
  const decision = evaluateOnlineSession({
    online: true,
    queuedMs: REPLAY_QUEUE_SAMPLE_MS + 60_000,
    onlineMs: 40 * 60_000,
  });
  assert.equal(decision.keepOnline, true);
  assert.equal(decision.allowReplay, true);
  assert.equal(decision.forceDisconnect, false);
  assert.equal(decision.samples.longQueue, true);
});

test("在线超过四小时仍保持会话，不按时钟强制断开", () => {
  const decision = evaluateOnlineSession({
    online: true,
    queuedMs: 5_000,
    onlineMs: ONLINE_DURATION_SAMPLE_MS + 60_000,
  });
  assert.equal(decision.keepOnline, true);
  assert.equal(decision.allowReplay, true);
  assert.equal(decision.forceDisconnect, false);
  assert.equal(decision.samples.longOnline, true);
});

test("仅因时钟请求强制断开必须拒绝", () => {
  const decision = evaluateOnlineSession({
    online: true,
    queuedMs: REPLAY_QUEUE_SAMPLE_MS + 1,
    onlineMs: ONLINE_DURATION_SAMPLE_MS + 1,
    clockForceDisconnect: true,
  });
  assert.equal(decision.forceDisconnect, false);
  assert.equal(decision.keepOnline, true);
  assert.equal(decision.rejectedClockDisconnect, true);
});

test("授权撤销或同店身份冲突才允许断开，离线只等待重连", () => {
  const revoked = evaluateOnlineSession({online: true, revoke: true});
  assert.equal(revoked.forceDisconnect, true);
  assert.equal(revoked.allowReplay, false);
  const conflict = evaluateOnlineSession({online: true, identityConflict: true});
  assert.equal(conflict.forceDisconnect, true);
  const offline = evaluateOnlineSession({online: false, queuedMs: REPLAY_QUEUE_SAMPLE_MS + 1});
  assert.equal(offline.forceDisconnect, false);
  assert.equal(offline.allowReplay, false);
  assert.equal(offline.keepOnline, false);
});
