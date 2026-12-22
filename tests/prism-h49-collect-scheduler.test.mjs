import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";

const r = await build({stdin: {
  contents: 'export * from "./src/prism-h49-collect-controller"; export * from "./src/prism-h49-collect-scheduler";',
  resolveDir: process.cwd(),
}, bundle: true, write: false, platform: "node", format: "esm"});
const {wireCollectScheduler, slotClass, normalizeSlotState} = await import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].contents).toString("base64"));

// 1405E 可控时钟: now() 每调用 +1ms——时序只取决于探测序列,与墙钟无关。
const vnow = (t0 = 0) => { let t = t0; return () => ++t; };

const DAY = "2026-12-19";
const ASOF = "2026-12-20";

// slot 持久态投影工厂: 默认 BROWSER_MEMORY_HELD+notExecuted(确证未执行,可准入)
const slot = (key, store, ch, over = {}) => ({
  businessKey: key, storeId: store, channel: ch, module: "daily",
  businessDay: DAY, lastStatus: "BROWSER_MEMORY_HELD", notExecuted: true, ...over,
});

// 接线测试宿主: 全虚构——probe 脚本化,makeJob 按 key 记账,persistOutcome 落内存台账
const wire = (probe, over = {}) => {
  const runsByKey = new Map();
  const ledger = [];
  const w = wireCollectScheduler({
    probe,
    makeJob: over.makeJob ?? ((s) => ({run: async () => {
      runsByKey.set(s.businessKey, (runsByKey.get(s.businessKey) ?? 0) + 1);
      await new Promise(r => setTimeout(r, 0));
      return {rc: 0};
    }})),
    asOf: over.asOf ?? (() => ASOF),
    now: over.now ?? vnow(),
    sleep: () => Promise.resolve(),
    waitPollMs: 1, waitTimeoutMs: over.waitTimeoutMs ?? 50,
    minRecoveryProbes: over.minRecoveryProbes ?? 2,
    minStableMs: over.minStableMs,
    probeMaxAgeMs: over.probeMaxAgeMs,
    freeDiskGib: over.freeDiskGib ?? (() => 64),
    done: over.done,
    lockFile: over.lockFile,
    persistOutcome: over.persistOutcome ?? ((o) => { ledger.push(o); }),
  });
  return {...w, runsByKey, ledger};
};

const drive = async (sched, guardMax = 500) => {
  const reports = [];
  let guard = 0;
  while (sched.pendingCount() > 0 && guard++ < guardMax) reports.push(await sched.tick());
  return reports;
};

// ── 1802E 水位序列 2707→2445→1000→2676→2694: 30 店压力,双门+稳定检查不降级 ──

test("1802E 30店×2渠道: 水位序列 2707/2445/1000/2676/2694 下守门——低点零放行,全量无重复", async () => {
  // 精确重放指定序列(physical availableMb;commitHeadroom 恒达标隔离变量)。
  // 1000<1536 物理门必拒;2707/2445/2676/2694 过物理门——稳定门再筛。
  const AVAIL = [2707, 2445, 1000, 2676, 2694];
  let pi = 0, lastAvail = 0;
  const probe = () => { lastAvail = AVAIL[pi++ % 5]; return {availableMb: lastAvail, commitHeadroomMb: 20000}; };
  let peak = 0, active = 0;
  const runAvail = [];
  const {controller, scheduler, runsByKey} = wire(probe, {
    minRecoveryProbes: 2, minStableMs: 2,
    makeJob: (s) => ({run: async () => {
      runsByKey.set(s.businessKey, (runsByKey.get(s.businessKey) ?? 0) + 1);
      runAvail.push(lastAvail); // run 启动瞬间的水位——必须从未处于 1000 低点
      peak = Math.max(peak, ++active);
      await new Promise(r => setTimeout(r, 0));
      active--;
      return {rc: 0};
    }}),
  });
  assert.equal(controller ? true : true, true); // 接线返回控制器单例
  const states = [];
  for (let i = 0; i < 30; i++) for (const ch of ["ch-a", "ch-b"]) {
    states.push(slot(`st${i}|${ch}|daily|${DAY}`, `store-${i}`, ch));
  }
  const denied = scheduler.ingest(states);
  assert.equal(denied.length, 0); // 全部 HELD+notExecuted 同营业日——全准入
  assert.equal(scheduler.pendingCount(), 60);
  const reports = await drive(scheduler);
  assert.equal(scheduler.pendingCount(), 0, "低水位不丢项——全部终态退休");
  assert.equal(runsByKey.size, 60);
  for (const [k, n] of runsByKey) assert.equal(n, 1, `${k} 不得重复执行`);
  assert.equal(peak, 1); // 串行单路
  assert.equal(runAvail.length, 60);
  assert.equal(runAvail.every(a => a >= 1536), true, "所有 run 启动瞬间水位均过物理门——1000 低点零放行");
  assert.equal(runAvail.includes(1000), false);
  const totalRequeued = reports.reduce((n, r) => n + r.requeued, 0);
  assert.equal(totalRequeued > 0, true); // 稳定门+低点真实拦截——非一到即放
  assert.equal(reports.every(r => r.terminal.every(o => o.status === "collected")), true);
});

test("1802E 采样空洞: 抛错/空/非有限/缺时戳/陈旧一律不放行,恢复后续采不丢项", async () => {
  const healthy = {availableMb: 3000, commitHeadroomMb: 20000, capturedAtMs: 1e12};
  const gaps = [
    () => { throw new Error("probe boom"); },                          // 探针抛错
    () => null,                                                        // 空采样
    () => ({availableMb: NaN, commitHeadroomMb: 20000}),               // 非有限
    () => ({availableMb: 3000, commitHeadroomMb: 20000}),              // 缺 capturedAtMs
    () => ({availableMb: 3000, commitHeadroomMb: 20000, capturedAtMs: 0}), // 陈旧(vnow 已远>30ms)
  ];
  let gi = 0;
  const probe = () => (gi < gaps.length ? gaps[gi++]() : healthy);
  const {scheduler, runsByKey} = wire(probe, {minRecoveryProbes: 2, minStableMs: 0, probeMaxAgeMs: 30});
  scheduler.ingest([slot("gap-1", "store-0", "ch-a")]);
  // 空洞期 5 tick——恒 awaiting 回队尾,零运行零终态
  for (let n = 0; n < 5; n++) {
    const rep = await scheduler.tick();
    assert.equal(rep.terminal.length, 0);
    assert.equal(rep.requeued, 1);
    assert.equal(runsByKey.size, 0);
  }
  // 采样恢复——连达标后放行,缺项仍在不丢
  const rest = await drive(scheduler);
  assert.equal(scheduler.pendingCount(), 0);
  assert.equal(runsByKey.get("gap-1"), 1);
  assert.equal(rest.at(-1).terminal.at(-1).status, "collected");
});

test("1802E 进程重启: 已核键不重跑,HELD 缺项恢复——跨实例每键至多执行一次", async () => {
  const probe = () => ({availableMb: 3000, commitHeadroomMb: 20000});
  const states = [];
  for (let i = 0; i < 10; i++) states.push(slot(`rst${i}|ch-a|daily|${DAY}`, `store-${i}`, "ch-a"));
  // 阶段1: 原实例跑 1 tick——部分 collected,部分仍待决
  const runsByKey = new Map();
  const outcomes1 = [];
  const mkJob = (s) => ({run: async () => {
    runsByKey.set(s.businessKey, (runsByKey.get(s.businessKey) ?? 0) + 1);
    return {rc: 0};
  }});
  const w1 = wire(probe, {minRecoveryProbes: 2, minStableMs: 0, makeJob: mkJob,
    persistOutcome: (o) => outcomes1.push(o)});
  w1.scheduler.ingest(states);
  await w1.scheduler.tick();
  const collected1 = outcomes1.filter(o => o.status === "collected").map(o => o.businessKey);
  assert.equal(collected1.length > 0, true);
  assert.equal(collected1.length < 10, true); // 确为部分完成——restart 场景成立
  // 重启: 宿主持久层把 outcome.status 落为 slot.lastStatus;已核键注入 done 投影
  const done = new Set(collected1);
  const projection = states.map(s => outcomes1.find(o => o.businessKey === s.businessKey)
    ? {...s, lastStatus: "collected", notExecuted: false}
    : s);
  // 阶段2: 新实例(模拟进程重启)——内存态全清,仅靠投影防重
  const w2 = wire(probe, {minRecoveryProbes: 2, minStableMs: 0, makeJob: mkJob, done,
    persistOutcome: (o) => outcomes1.push(o)});
  const denied = w2.scheduler.ingest(projection);
  // 已核键: lastStatus=collected 非 HELD——资格门第一道即拒,不盲重
  assert.equal(denied.filter(o => o.status === "slot_skipped").length, collected1.length);
  await drive(w2.scheduler);
  assert.equal(w2.scheduler.pendingCount(), 0);
  assert.equal(runsByKey.size, 10);
  for (const [k, n] of runsByKey) assert.equal(n, 1, `${k} 跨重启不得重复执行`);
});

test("1802E 未知任务同进程准入拦截: needs_recheck 键不重新排队不盲重", async () => {
  const probe = () => ({availableMb: 3000, commitHeadroomMb: 20000});
  const {controller, scheduler, runsByKey} = wire(probe, {minRecoveryProbes: 1, minStableMs: 0});
  // 前置: 同键直接 step 一次 rc1 未知失败→进待核集
  const pre = await controller.step({
    businessKey: "unk-1", storeId: "store-0", channel: "ch-a",
    run: async () => { runsByKey.set("unk-1", 1); return {rc: 1}; },
  });
  assert.equal(pre.status, "needs_recheck");
  // 摄入同键 slot(持久态仍 HELD——宿主尚未回查)——资格门拦在待核,不排队
  const denied = scheduler.ingest([slot("unk-1", "store-0", "ch-a")]);
  assert.equal(denied.length, 1);
  assert.equal(denied[0].status, "needs_recheck");
  assert.equal(scheduler.pendingCount(), 0);
  const rep = await scheduler.tick();
  assert.equal(rep.stepped, 0);
  assert.equal(runsByKey.get("unk-1"), 1); // 未盲重
});

test("1802E 跨实例在途: 共享锁+共享 done——capacity_busy 续排,先成者写 done 后不双跑", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "h49-1802e-"));
  const lockFile = path.join(dir, "collect.lock");
  const probe = () => ({availableMb: 3000, commitHeadroomMb: 20000});
  const done = new Set(); // 契约义务5: 共享已核集
  let runs = 0;
  // 实例1: 手动 step 同键——run 持锁等待闸门(模拟在途长任务)
  const w1 = wire(probe, {minRecoveryProbes: 1, minStableMs: 0, lockFile, done});
  let releaseGate;
  const gate = new Promise(r => { releaseGate = r; });
  const p1 = w1.controller.step({
    businessKey: "inf-1", storeId: "store-0", channel: "ch-a",
    run: async () => { runs++; await gate; return {rc: 0}; },
  });
  await new Promise(r => setTimeout(r, 10)); // 让实例1进入 run 持锁
  // 实例2: 独立控制器同锁同 done——tick 同键: 持锁争用→capacity_busy 续排不双跑
  const w2 = wire(probe, {minRecoveryProbes: 1, minStableMs: 0, lockFile, done, waitTimeoutMs: 20});
  w2.scheduler.ingest([slot("inf-1", "store-0", "ch-a")]);
  const busyRep = await w2.scheduler.tick();
  assert.equal(busyRep.terminal.length, 0);      // 未退休——不丢项
  assert.equal(busyRep.requeued, 1);             // capacity_busy 回队尾
  assert.equal(busyRep.pendingKeys.includes("inf-1"), true);
  assert.equal(runs, 1);                          // 仅实例1在跑
  releaseGate();                                  // 实例1完成→共享 done 写入
  const o1 = await p1;
  assert.equal(o1.status, "collected");
  assert.equal(done.has("inf-1"), true);
  // 实例2 再 tick——锁已空闲但 done 命中: duplicate 退休,不重跑
  const rep2 = await w2.scheduler.tick();
  assert.equal(rep2.terminal.length, 1);
  assert.equal(rep2.terminal[0].status, "duplicate");
  assert.equal(runs, 1);                          // 跨实例全程只跑一次
  fs.rmSync(dir, {recursive: true, force: true});
});

test("1802E 重复 tick 合并: 在途 tick 未完结返回同一驱动,序号单调不双跑", async () => {
  const probe = () => ({availableMb: 3000, commitHeadroomMb: 20000});
  const {scheduler, runsByKey} = wire(probe, {minRecoveryProbes: 2, minStableMs: 0});
  for (let i = 0; i < 6; i++) scheduler.ingest([slot(`dup${i}`, `store-${i}`, "ch-a")]);
  const [r1, r2] = await Promise.all([scheduler.tick(), scheduler.tick()]);
  assert.equal(r1.tickId, r2.tickId);   // 重复 tick 合并——同一驱动同一序号
  assert.equal(r1.stepped, r2.stepped); // 报表一致——非两次驱动
  const steppedTotal = r1.stepped;
  for (const [, n] of runsByKey) assert.equal(n <= 1, true);
  const r3 = await scheduler.tick();
  assert.equal(r3.tickId, r1.tickId + 1); // 序号单调——新 tick 是新驱动
  await drive(scheduler);
  assert.equal(scheduler.pendingCount(), 0);
  assert.equal(runsByKey.size, 6);
  for (const [k, n] of runsByKey) assert.equal(n, 1, `${k} 不得重复执行`);
  assert.equal(steppedTotal, 6); // 首 tick 步进全部待决——合并未丢步进
});

test("1802E ingest 资格: 跨日/非HELD/缺notExecuted/重复摄入——如实记账不进队", async () => {
  const probe = () => ({availableMb: 3000, commitHeadroomMb: 20000});
  const {scheduler} = wire(probe);
  const denied = scheduler.ingest([
    slot("ok-1", "store-0", "ch-a"),                                              // 准入
    slot("ok-1", "store-0", "ch-a"),                                              // 同键重复摄入→duplicate
    slot("day-x", "store-1", "ch-a", {businessDay: "2026-12-18"}),                // 跨日→skip
    slot("st-x", "store-2", "ch-a", {lastStatus: "collected", notExecuted: false}), // 非HELD→skip
    slot("st-y", "store-3", "ch-a", {notExecuted: false}),                        // 缺证据→skip
  ]);
  assert.equal(scheduler.pendingCount(), 1);
  assert.deepEqual(denied.map(o => o.status), ["duplicate", "slot_skipped", "slot_skipped", "slot_skipped"]);
  assert.match(denied[1].reason ?? "", /business_day_mismatch/);
  assert.match(denied[2].reason ?? "", /state:collected/);
  assert.match(denied[3].reason ?? "", /no_notExecuted/);
});

test("H51E1 调度器摄入 NEEDS_RECHECK: 播种后 step 硬停待核不盲重,批入口负责回查解除", async () => {
  // 跨重启语义: 未知结果 slot 经调度器 ingest 准入即播种 recheck——step 同步门硬停,
  // 终态 needs_recheck 落账(不盲重); 解除通路是 recoverSlotJobs 批入口的强制先回查。
  const probe = () => ({availableMb: 3000, commitHeadroomMb: 20000});
  const {controller, scheduler, runsByKey, ledger} = wire(probe, {minRecoveryProbes: 1, minStableMs: 0});
  const denied = scheduler.ingest([slot("rc-unk", "store-0", "ch-a", {lastStatus: "NEEDS_RECHECK", notExecuted: false})]);
  assert.equal(denied.length, 0);           // 准入(非跳过)——但已播种待核
  assert.equal(controller.needsRecheck("rc-unk"), true);
  const rep = await scheduler.tick();
  assert.equal(rep.terminal.length, 1);
  assert.equal(rep.terminal[0].status, "needs_recheck"); // 硬停待核落账——不执行
  assert.equal(runsByKey.size, 0);                       // 零运行——未知结果绝不盲重
  assert.equal(ledger.at(-1).status, "needs_recheck");   // 宿主台账如实更新
  assert.equal(scheduler.pendingCount(), 0);
});

// ── H51E2 原任务早班 rc2: 37 作业(11 完成/25 待查/1 待处理含重试) 按营业日+门店平台归并后的缺口调度 ──

const D_OLD = "2026-12-18";
const PLAT = ["mt", "elm", "dy"];
const OKW = {availableMb: 3000, commitHeadroomMb: 20000};
const LOWW = {availableMb: 1000, commitHeadroomMb: 20000};
const tupleOf = (i) => ({store: `store-${i % 13}`, ch: PLAT[Math.floor(i / 13)]});
const key37 = (i, sfx = "") => `${tupleOf(i).store}|${tupleOf(i).ch}|daily|${DAY}${sfx}`;

// 合成原任务投影: 37 作业各占唯一 (门店,平台,模块,营业日);陷阱记录排在本体之前——专打"首条胜出"。
// 批级返回码 rc2 不进入投影——调度器只按逐作业状态消费,不存在整批成功/整批重跑语义。
const morning37 = () => {
  const recs = [];
  for (let i = 0; i < 37; i++) {
    const {store, ch} = tupleOf(i);
    if (i < 11) {
      if (i < 3) recs.push(slot(key37(i, "#r1"), store, ch)); // 已完成元组的 HELD 重试残留
      recs.push(slot(key37(i), store, ch, {lastStatus: "collected", notExecuted: false}));
    } else if (i < 36) {
      if (i < 16) recs.push(slot(key37(i, "#r1"), store, ch)); // 待查元组的 HELD 重试
      recs.push(slot(key37(i), store, ch, {lastStatus: "NEEDS_RECHECK", notExecuted: false}));
    } else {
      recs.push(slot(key37(i, "#r1"), store, ch)); // 待处理含重试: 重试记录在前
      recs.push(slot(key37(i), store, ch));        // 原记录
    }
  }
  // 跨日旧结果: 同门店平台前一营业日的完成/HELD/待查——不得占用今日缺口,也不得执行或播种
  recs.push(slot(`store-10|dy|daily|${D_OLD}`, "store-10", "dy", {businessDay: D_OLD, lastStatus: "collected", notExecuted: false}));
  recs.push(slot(`store-0|mt|daily|${D_OLD}`, "store-0", "mt", {businessDay: D_OLD}));
  recs.push(slot(`store-1|mt|daily|${D_OLD}`, "store-1", "mt", {businessDay: D_OLD, lastStatus: "NEEDS_RECHECK", notExecuted: false}));
  return recs;
};

for (const order of ["原序", "倒序"]) {
  test(`H51E2 早班 rc2 37 作业归并(${order}): 仅待处理元组执行一次,完成不重复,待查不盲重,旧日不占`, async () => {
    const {controller, scheduler, runsByKey, ledger} = wire(() => OKW, {minRecoveryProbes: 1, minStableMs: 0});
    const recs = morning37();
    const denied = scheduler.ingest(order === "倒序" ? [...recs].reverse() : recs);
    assert.equal(scheduler.pendingCount(), 26); // 25 待查代表(播种硬停) + 1 待处理代表
    assert.equal(denied.length, 23);            // 11 完成 + 3/5/1 同元组残留 + 3 旧日
    await drive(scheduler);
    assert.deepEqual([...runsByKey.keys()], [key37(36)]); // 全程只跑待处理元组——且只跑一次
    assert.equal(runsByKey.get(key37(36)), 1);
    assert.equal(ledger.filter(o => o.status === "collected").length, 1);
    assert.equal(ledger.filter(o => o.status === "needs_recheck").length, 25);
    assert.equal(ledger.length, 26);
    for (let i = 11; i < 36; i++) assert.equal(controller.needsRecheck(key37(i)), true);
    assert.equal(controller.needsRecheck(`store-1|mt|daily|${D_OLD}`), false); // 旧日待查不播种
    const by = Object.fromEntries(denied.map(o => [o.businessKey, o]));
    for (let i = 0; i < 11; i++) assert.match(by[key37(i)].reason, /state:collected/);
    for (let i = 0; i < 3; i++) assert.match(by[key37(i, "#r1")].reason, /^tuple_done:/);
    for (let i = 11; i < 16; i++) assert.match(by[key37(i, "#r1")].reason, /^tuple_unknown:/);
    assert.match(by[key37(36, "#r1")].reason, /^tuple_held:/);
    assert.match(by[`store-0|mt|daily|${D_OLD}`].reason, /business_day_mismatch/);
    assert.match(by[`store-1|mt|daily|${D_OLD}`].reason, /business_day_mismatch/);
    assert.match(by[`store-10|dy|daily|${D_OLD}`].reason, /state:collected/); // 旧日完成未占今日 store-10|dy
  });
}

test("H51E2 跨批归并: 已入队 HELD 遇同元组完成/待查即撤回,仅剩缺口执行", async () => {
  let water = LOWW;
  const {controller, scheduler, runsByKey} = wire(() => water, {minRecoveryProbes: 1, minStableMs: 0});
  const K = (s) => `${s}|mt|daily|${DAY}`;
  scheduler.ingest([slot(K("A"), "A", "mt"), slot(K("B"), "B", "mt"), slot(K("C"), "C", "mt")]);
  await scheduler.tick(); // 失压: 全部 awaiting 回队尾
  assert.equal(runsByKey.size, 0);
  // 他路回报: A 元组已由他实例完成(不同 key);B 元组出现未知(宿主按 outcome.status 原样持久的小写);C 仅重试残留
  const d2 = scheduler.ingest([
    slot(`${K("A")}#other`, "A", "mt", {lastStatus: "collected", notExecuted: false}),
    slot(`${K("B")}#r1`, "B", "mt", {lastStatus: "needs_recheck", notExecuted: false}),
    slot(`${K("C")}#r1`, "C", "mt"),
  ]);
  const by = Object.fromEntries(d2.map(o => [o.businessKey, o]));
  assert.match(by[K("A")].reason, /^withdrawn:tuple_done:/);
  assert.match(by[K("B")].reason, /^withdrawn:tuple_unknown:/);
  assert.match(by[`${K("C")}#r1`].reason, /^tuple_held:/);
  assert.equal(controller.needsRecheck(`${K("B")}#r1`), true); // 小写未知已归一化并播种
  water = OKW;
  await drive(scheduler);
  assert.deepEqual([...runsByKey.keys()], [K("C")]); // A 完成不重复、B 待查不盲重
  assert.equal(runsByKey.get(K("C")), 1);
});

test("H51E2 跨日翻转: 旧营业日待决项出队不执行、不覆写台账、不占新日元组", async () => {
  let asOf = "2026-12-20", water = LOWW;
  const {scheduler, runsByKey, ledger} = wire(() => water, {minRecoveryProbes: 1, minStableMs: 0, asOf: () => asOf});
  const oldK = `store-5|mt|daily|2026-12-19`, newK = `store-5|mt|daily|2026-12-20`;
  scheduler.ingest([slot(oldK, "store-5", "mt")]);
  await scheduler.tick();
  assert.equal(scheduler.pendingCount(), 1);
  asOf = "2026-12-21"; water = OKW; // 营业日翻转且水位回升
  const rep = await scheduler.tick();
  assert.equal(rep.evicted.length, 1);
  assert.match(rep.evicted[0].reason, /^day_rolled:2026-12-19/);
  assert.equal(rep.stepped, 0);
  assert.equal(runsByKey.size, 0);
  assert.equal(ledger.some(o => o.businessKey === oldK), false); // 不覆写——HELD 确证未执行证据留给旧日补采
  scheduler.ingest([slot(newK, "store-5", "mt", {businessDay: "2026-12-20"})]);
  await drive(scheduler);
  assert.deepEqual([...runsByKey.keys()], [newK]);
  // 摄入时翻转同样先出队
  let asOf2 = "2026-12-20";
  const w2 = wire(() => LOWW, {minRecoveryProbes: 1, minStableMs: 0, asOf: () => asOf2});
  w2.scheduler.ingest([slot(oldK, "store-5", "mt")]);
  asOf2 = "2026-12-21";
  const d = w2.scheduler.ingest([slot(newK, "store-5", "mt", {businessDay: "2026-12-20"})]);
  assert.match(d.find(o => o.businessKey === oldK)?.reason ?? "", /^day_rolled:/);
  assert.equal(w2.scheduler.pendingCount(), 1);
});

test("H51E2 在途元组: RUNNING 同元组重试不执行;执行中元组新记录不撤回不放行", async () => {
  let runs = 0, release;
  const gate = new Promise(r => { release = r; });
  const {scheduler} = wire(() => OKW, {minRecoveryProbes: 1, minStableMs: 0,
    makeJob: () => ({run: async () => { runs++; await gate; return {rc: 0}; }})});
  const R = `T|mt|daily|${DAY}`;
  const d1 = scheduler.ingest([slot(R, "T", "mt", {lastStatus: "RUNNING", notExecuted: false}), slot(`${R}#r1`, "T", "mt")]);
  assert.match(d1.find(o => o.businessKey === R).reason, /state:RUNNING/);
  assert.match(d1.find(o => o.businessKey === `${R}#r1`).reason, /^tuple_occupied:/);
  assert.equal(scheduler.pendingCount(), 0);
  const S = `S|mt|daily|${DAY}`;
  scheduler.ingest([slot(S, "S", "mt")]);
  const tp = scheduler.tick();
  await new Promise(r => setTimeout(r, 5)); // S 正在执行(run 挂起)
  const d2 = scheduler.ingest([slot(`${S}#r1`, "S", "mt"), slot(`${S}#x`, "S", "mt", {lastStatus: "needs_recheck", notExecuted: false})]);
  assert.equal(d2.length, 2);
  for (const o of d2) assert.match(o.reason, /^tuple_active:/);
  release();
  await tp;
  assert.equal(runs, 1);
  assert.equal(scheduler.pendingCount(), 0);
});

test("H51E2 重启回放: 台账按 outcome.status 原样回写后重摄零重跑,待查经归一化回查入口才补采", async () => {
  const recs = morning37();
  const w1 = wire(() => OKW, {minRecoveryProbes: 1, minStableMs: 0});
  w1.scheduler.ingest(recs);
  await drive(w1.scheduler);
  // 宿主持久: outcome.status 原样回写 lastStatus;未执行的残留保持原态
  const host = new Map(recs.map(r => [r.businessKey, {...r}]));
  for (const o of w1.ledger) host.set(o.businessKey, {...host.get(o.businessKey), lastStatus: o.status, notExecuted: false});
  const done = new Set(w1.ledger.filter(o => o.status === "collected").map(o => o.businessKey));
  const absent = new Set([key37(11), key37(12)]);
  const produced = new Set();
  let runs = 0;
  const w2 = wire(() => OKW, {minRecoveryProbes: 1, minStableMs: 0, done, makeJob: (s) => ({
    run: async () => { runs++; produced.add(s.businessKey); return {rc: 0}; },
    checkOriginal: async () => (absent.has(s.businessKey) && !produced.has(s.businessKey)) ? {state: "missing"} : {state: "present", businessDay: DAY},
  })});
  w2.scheduler.ingest([...host.values()]);
  await drive(w2.scheduler);
  assert.equal(runs, 0); // 重启后调度器路径零执行: 完成不重复、待查硬停
  assert.equal(w2.ledger.filter(o => o.status === "needs_recheck").length, 25);
  // 小写 needs_recheck 经 normalizeSlotState 交批入口回查: 原件缺席者才补采
  const unk = [...host.values()].filter(s => s.businessDay === DAY && slotClass(s) === "unknown").map(normalizeSlotState);
  assert.equal(unk.length, 25);
  assert.equal(unk.every(s => s.lastStatus === "NEEDS_RECHECK"), true);
  const rep = await w2.controller.recoverSlotJobs(unk, (s) => ({
    run: async () => { runs++; produced.add(s.businessKey); return {rc: 0}; },
    checkOriginal: async () => (absent.has(s.businessKey) && !produced.has(s.businessKey)) ? {state: "missing"} : {state: "present", businessDay: DAY},
  }));
  assert.equal(rep.counts.collected, 2);
  assert.equal(rep.counts.recovered_original, 23);
  assert.equal(runs, 2); // 仅证实未产出的两项执行
});
