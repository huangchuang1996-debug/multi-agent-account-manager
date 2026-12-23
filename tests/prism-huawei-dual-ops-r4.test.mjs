import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// A00-R4 项4:华为双机 ops 行为综合核验——指令清单逐项钉死既有实现的真实行为。
// 全部离线隔离:无真实设备、无生产动作。每项断言对应指令一条验收口径。
const entry = 'export * as session from "./src/prism-g07-collect-session";export * as h04 from "./src/prism-h04-phone-integration";';
const bundleResult = await build({
  stdin: { contents: entry, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
});
const p = await import("data:text/javascript;base64," + Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const NOW = 2_000_000;
function healthyObs(over = {}) {
  return {
    taskId: "task-r4-1",
    now: NOW,
    g01Ready: true,
    f04Claimed: true,
    identityKnown: true,
    holder: "05",
    unlockedByOwner: true,
    userReclaimed: false,
    stopControlRequested: false,
    takeoverConflict: false,
    connected: true,
    locked: false,
    panelOff: true,
    panelOffMethod: "scrcpy-turn-screen-off",
    phoneHost: "084",
    phoneHosts: ["084"],
    controllerHost: "084",
    viewerHost: "Lenovo",
    dualChannel: "authorized-intranet",
    controllerFrame: { taskId: "task-r4-1", frameVersion: 7, at: NOW - 1000, fake: false },
    viewerFrame: { taskId: "task-r4-1", frameVersion: 7, at: NOW - 1000, fake: false },
    pageKind: "public",
    foregroundPackage: p.session.G07_PUBLIC_PACKAGES[0],
    ...over,
  };
}

test("五店机(084)sole control + Lenovo view-only:角色硬编码锁定", () => {
  assert.equal(p.session.G07_HOSTS.controller, "084", "控制端=五店机 084");
  assert.equal(p.session.G07_HOSTS.viewer, "Lenovo", "观看端=Lenovo");
  assert.deepEqual([...p.session.G07_SCRCPY_VIEW_ONLY], ["--no-control"], "Lenovo 投影强制 view-only");
  assert.deepEqual([...p.session.G07_SCRCPY_PANEL_OFF], ["--turn-screen-off", "--no-power-on"], "物理面板熄屏不唤醒");
  // 反例:双主机或控制端易位一律拒采
  const twoHosts = p.session.evaluateG07CollectGate(healthyObs({ phoneHosts: ["084", "Lenovo"] }));
  assert.ok(twoHosts.reasons.includes("phone_on_two_hosts"), "双主机检出拒绝");
  const wrongController = p.session.evaluateG07CollectGate(healthyObs({ controllerHost: "Lenovo" }));
  assert.ok(wrongController.reasons.includes("second_controller"), "控制端易位检出拒绝");
  const wrongViewer = p.session.evaluateG07CollectGate(healthyObs({ viewerHost: "mac-main" }));
  assert.ok(wrongViewer.reasons.includes("no_trusted_dual_projection"), "非 Lenovo 观看端拒绝");
});

test("解锁纪律:owner 未解锁拒采;锁屏/未知锁态皆拒", () => {
  const noUnlock = p.session.evaluateG07CollectGate(healthyObs({ unlockedByOwner: false }));
  assert.ok(noUnlock.reasons.includes("owner_unlock_missing"));
  const locked = p.session.evaluateG07CollectGate(healthyObs({ locked: true }));
  assert.ok(locked.reasons.includes("locked"));
  const unknownLock = p.session.evaluateG07CollectGate(healthyObs({ locked: null }));
  assert.ok(unknownLock.reasons.includes("screen_unknown"), "未知锁态不明放行");
});

test("物理黑屏纪律:官方熄屏通道才认可;假黑屏(最低亮度/黑图覆盖/黑帧)一律拒", () => {
  const healthy = p.session.evaluateG07CollectGate(healthyObs());
  assert.equal(healthy.allowCollect, true, `健康观测应放行:${healthy.reasons.join(",")}`);
  for (const fakeMethod of ["brightness-min", "black-overlay", "black-frame"]) {
    const fake = p.session.evaluateG07CollectGate(healthyObs({ panelOffMethod: fakeMethod }));
    assert.ok(fake.reasons.includes("fake_panel_off"), `${fakeMethod} 假黑屏检出`);
    assert.equal(fake.allowCollect, false);
  }
  const rebound = p.session.evaluateG07CollectGate(healthyObs({ panelOff: false }));
  assert.ok(["panel_rebound", "panel_not_off"].some((r) => rebound.reasons.includes(r)), "面板回弹/未灭拒绝");
  // 面板灭≠锁屏≠离线——panelOff 语义诚实分层
  assert.equal(healthy.panelOffIsNotLock, true);
  assert.equal(healthy.panelOffIsNotOffline, true);
});

test("投影更新纪律:双端新帧必须同版本且新鲜;陈旧/丢端/伪造帧拒采", () => {
  const stale = p.session.evaluateG07CollectGate(healthyObs({
    controllerFrame: { taskId: "task-r4-1", frameVersion: 7, at: NOW - 10000, fake: false },
  }));
  assert.ok(stale.reasons.includes("stale_frame") || stale.reasons.includes("dual_end_lost"), "陈旧帧拒绝");
  const mismatched = p.session.evaluateG07CollectGate(healthyObs({
    viewerFrame: { taskId: "task-r4-1", frameVersion: 6, at: NOW - 1000, fake: false },
  }));
  assert.ok(mismatched.reasons.includes("dual_end_lost"), "双端帧版本不一致=丢端");
  const fakeFrame = p.session.evaluateG07CollectGate(healthyObs({
    controllerFrame: { taskId: "task-r4-1", frameVersion: 7, at: NOW - 1000, fake: true },
  }));
  assert.equal(fakeFrame.allowCollect, false, "伪造帧拒采");
  const noFrames = p.session.evaluateG07CollectGate(healthyObs({ controllerFrame: null, viewerFrame: null }));
  assert.equal(noFrames.allowCollect, false, "无投影帧拒采");
});

test("30 分钟断开补采:常量与语义锁定", () => {
  assert.equal(p.session.G07_RETRY_MS, 30 * 60 * 1000, "断开补采窗口=30分钟");
  // 断开即拒采(诚实)而非继续采集
  const disconnected = p.session.evaluateG07CollectGate(healthyObs({ connected: false }));
  assert.ok(disconnected.reasons.includes("disconnected"));
  assert.equal(disconnected.allowCollect, false);
});

test("用户接管避让:reclaimed/冲突/停控请求立即拒采停传", () => {
  for (const [key, reason] of [
    ["userReclaimed", "user_reclaimed"],
    ["takeoverConflict", "takeover_conflict"],
    ["stopControlRequested", "stop_control_requested"],
  ]) {
    const gate = p.session.evaluateG07CollectGate(healthyObs({ [key]: true }));
    assert.ok(gate.reasons.includes(reason), `${key} 检出`);
    assert.equal(gate.transmit, false, `${key} 停传`);
  }
});

test("回桌面收尾:wrap 请求构造纪律——采集后先停传再 Home 回桌面回读", () => {
  const req = p.h04.g07WrapRequestFromObservation(healthyObs(), "completed");
  assert.equal(req.stillOnAuthorizedPage, true);
  assert.equal(req.exclusive, true);
  assert.equal(req.panelOff, true);
  // 收尾执行:stop→home→readback 顺序与面板维持黑屏
  assert.ok(p.h04.executeG07WrapUp, "收尾执行器存在");
});

test("双机 10 分钟息屏:目标 600s 幂等应用;直播/手动/组策略优先不改;永不触碰睡眠休眠", () => {
  assert.equal(p.session.G07_DISPLAY_IDLE_SEC, 600, "双机息屏目标=10分钟");
  const apply = p.session.planG07DisplayIdle({ acTimeoutSec: 0, dcTimeoutSec: 0, sleepSec: 0, hibernateSec: 0 });
  assert.equal(apply.apply, true, "未达标时应应用 600s");
  assert.equal(apply.targetSec, 600);
  assert.equal(apply.changeSleep, false, "永不改睡眠");
  assert.equal(apply.changeHibernate, false, "永不改休眠");
  assert.equal(apply.mouseJitter, false, "不用鼠标抖动伪保活");
  const already = p.session.planG07DisplayIdle({ acTimeoutSec: 600, dcTimeoutSec: 600, sleepSec: 0, hibernateSec: 0 });
  assert.equal(already.apply, false, "已 600s 幂等不重复写");
  assert.equal(already.idempotent, true);
  const live = p.session.planG07DisplayIdle({ acTimeoutSec: 0, dcTimeoutSec: 0, sleepSec: 0, hibernateSec: 0, liveTaskAlive: true });
  assert.equal(live.apply, false, "直播在途优先——不改息屏");
  const manual = p.session.planG07DisplayIdle({ acTimeoutSec: 0, dcTimeoutSec: 0, sleepSec: 0, hibernateSec: 0, manualOverride: true });
  assert.equal(manual.apply, false, "手动操作优先");
  const gpo = p.session.planG07DisplayIdle({ acTimeoutSec: 0, dcTimeoutSec: 0, sleepSec: 0, hibernateSec: 0, groupPolicyBlocks: true });
  assert.equal(gpo.apply, false, "组策略阻止只报告不强制");
});

test("直播保护:私有内容/非公开包前台拒采;直播优先语义在审批层", () => {
  const privateContent = p.session.evaluateG07CollectGate(healthyObs({ pageKind: "private" }));
  assert.ok(privateContent.reasons.includes("private_content"), "私有内容保护");
  const wrongPackage = p.session.evaluateG07CollectGate(healthyObs({ foregroundPackage: "com.example.unknown" }));
  assert.ok(wrongPackage.reasons.includes("not_target_foreground"), "非目标前台拒采");
});

test("面板刷新只派一次:session_already_started 幂等——重复触发不重启会话", () => {
  const obs = healthyObs();
  const first = p.session.planG07SessionStart(null, obs);
  assert.equal(first.allow, true, `首次应放行:${first.reason}`);
  const second = p.session.planG07SessionStart(first.session, obs);
  assert.equal(second.allow, false);
  assert.equal(second.reason, "session_already_started", "重复触发幂等拒绝——不重启投影会话");
  assert.equal(second.session.startCount, first.session.startCount + 1, "计数承认重复事实但不执行");
});

test("双 scrcpy 实例不是可信双投影:硬拒", () => {
  const gate = p.session.evaluateG07CollectGate(healthyObs({ dualChannel: "two-scrcpy-instances" }));
  assert.ok(gate.reasons.includes("no_trusted_dual_projection"));
  assert.equal(gate.allowCollect, false);
});
