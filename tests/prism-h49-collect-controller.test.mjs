import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";

const r = await build({stdin: {
  contents: 'export * from "./src/prism-h49-collect-controller";',
  resolveDir: process.cwd(),
}, bundle: true, write: false, platform: "node", format: "esm"});
const {H49CollectController, prevBusinessDay} = await import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].contents).toString("base64"));

const OK = {availableMb: 2210, commitHeadroomMb: 24360};
const LOW = {availableMb: 1100, commitHeadroomMb: 1200};

// 1405E 可控时钟: now() 每调用 +1ms——超时/回升判定只取决于探测序列,与墙钟抖动无关。
// waitForCapacity 每次循环一次 now() → LOW 恒低时 waitTimeoutMs 次迭代确定超时;
// 达标则 streak 达 minRecoveryProbes 即放,timeout 只在探测未达标时计数。
const vnow = (t0 = 0) => { let t = t0; return () => ++t; };

const job = (key, rc = 0, out = "ok") => ({
  businessKey: key, storeId: "fiction-store", channel: "fiction-ch",
  run: async () => ({ rc, output: out }),
});

const mkDeps = (probe, over = {}) => ({
  probe,
  now: over.now,
  sleep: over.sleep ?? (() => Promise.resolve()),
  waitPollMs: 1, waitTimeoutMs: over.waitTimeoutMs ?? 50,
  done: over.done, lockFile: over.lockFile, lockIo: over.lockIo,
  minRecoveryProbes: over.minRecoveryProbes, frozenRoutes: over.frozenRoutes,
  asOf: over.asOf, probeMaxAgeMs: over.probeMaxAgeMs, minStableMs: over.minStableMs,
});

// ── 审计四模式: 并发 twoKeys/sameKey 峰值必须=1,retryFailure 可重试,sequential 幂等 ──

test("并发 twoKeys: 串行管道 peak=1 无双跑", async () => {
  let active = 0, peak = 0, runs = 0;
  const c = new H49CollectController(mkDeps(() => OK));
  const j = (k) => ({...job(k), run: async () => { runs++; peak = Math.max(peak, ++active); await new Promise(r => setTimeout(r, 20)); active--; return {rc: 0}; }});
  const out = await Promise.all([c.submit(j("one")), c.submit(j("two"))]);
  assert.equal(peak, 1);
  assert.equal(runs, 2);
  assert.deepEqual(out.map(r => r.status), ["collected", "collected"]);
});

test("并发 sameKey: 同键合并只跑一次", async () => {
  let runs = 0, active = 0, peak = 0;
  const c = new H49CollectController(mkDeps(() => OK));
  const j = () => ({...job("one"), run: async () => { runs++; peak = Math.max(peak, ++active); await new Promise(r => setTimeout(r, 20)); active--; return {rc: 0}; }});
  const out = await Promise.all([c.submit(j()), c.submit(j())]);
  assert.equal(peak, 1);
  assert.equal(runs, 1); // 同键合并——inflight 命中
  assert.equal(out.filter(r => r.status === "collected").length, 1);
  assert.equal(out.filter(r => r.status === "duplicate").length, 1);
});

test("retryFailure: 显式 notExecuted=已证实未执行不记键,恢复后可重试", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => OK));
  const j = () => ({...job("one"), run: async () => { runs++; return {rc: runs === 1 ? 4 : 0, notExecuted: runs === 1}; }});
  const a = await c.submit(j());
  assert.equal(a.status, "resource_failed"); // 显式未执行≠已成功
  assert.equal(c.needsRecheck("one"), false); // 已证实未执行——不需回查即可重试
  const b = await c.submit(j());
  assert.equal(b.status, "collected"); // 重试成功
  assert.equal(runs, 2);
});

test("rc4 不自动推断未执行: 裸 rc4→needs_recheck,回查后才可重提", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => OK));
  const j = () => ({...job("one"), run: async () => { runs++; return {rc: runs === 1 ? 4 : 0}; }});
  const a = await c.submit(j());
  assert.equal(a.status, "needs_recheck"); // rc4=不完整≠未执行——未知先回查
  assert.equal(c.needsRecheck("one"), true);
  const held = await c.submit(j()); // 直提也被拦——不得绕过回查
  assert.equal(held.status, "needs_recheck");
  assert.equal(runs, 1); // 未回查不重跑(可能已部分执行)
  c.markRechecked("one");
  const b = await c.submit(j());
  assert.equal(b.status, "collected");
  assert.equal(runs, 2);
});

test("sequential: 顺序同键第二提交=duplicate", async () => {
  const c = new H49CollectController(mkDeps(() => OK));
  const a = await c.submit(job("one"));
  const b = await c.submit(job("one"));
  assert.equal(a.status, "collected");
  assert.equal(b.status, "duplicate");
});

test("排队退让: 资源不足先等待,恢复后放行", async () => {
  let i = 0;
  const snaps = [LOW, LOW, LOW, OK, OK];
  const c = new H49CollectController(mkDeps(() => snaps[Math.min(i++, snaps.length - 1)], {now: vnow()}));
  const r = await c.submit(job("k2"));
  assert.equal(r.status, "collected");
});

test("超时重检: 资源持续不足超上限→resource_wait_timeout 不启动 job", async () => {
  let ran = 0;
  const c = new H49CollectController(mkDeps(() => LOW, {waitTimeoutMs: 30, now: vnow()}));
  const r = await c.submit({...job("k3"), run: async () => { ran++; return {rc: 0}; }});
  assert.equal(r.status, "resource_wait_timeout");
  assert.equal(ran, 0);
});

test("未知失败(rc 非 4)→needs_recheck 不盲重,markRechecked 后才可重提", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => OK));
  const j = () => ({...job("one"), run: async () => { runs++; return {rc: runs === 1 ? 7 : 0}; }});
  const a = await c.submit(j());
  assert.equal(a.status, "needs_recheck");
  const held = await c.resume([j()]);
  assert.equal(held[0].status, "needs_recheck"); // 回查前不重试
  c.markRechecked("one");
  const b = await c.resume([j()]);
  assert.equal(b[0].status, "collected");
});

test("跨进程文件锁: 持锁期间第二实例=capacity_busy", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "h49-lock-"));
  const lf = path.join(dir, "collect.lock");
  // 预置锁文件模拟他进程持锁
  fs.writeFileSync(lf, "99999 other-key 0");
  const c = new H49CollectController(mkDeps(() => OK, {lockFile: lf, waitTimeoutMs: 20, now: vnow()}));
  const r = await c.submit(job("k9"));
  assert.equal(r.status, "capacity_busy");
});

// ── 1328E 五店采集恢复: 串行补采/恢复复核/超时查原件/静默失败/冻结路由/去重退让 ──

// 固定原件态作业: original 为常量——用于"原件本就在/本就不在"的情形
const srcJob = (key, storeId, channel, {rc = 0, original = "missing", run, businessDay} = {}) => ({
  businessKey: key, storeId, channel, businessDay,
  run: run ?? (async () => ({rc, output: `out:${key}`})),
  checkOriginal: async () => original,
});

// 产出跟踪作业: run 成功后 produced=true(真实语义:run 才写 source_result);
// silent=true 模拟静默平台——rc0 但永不产出原件。
// 1341E: produced 时原件携 businessDay/artifactDay/windowKind——采信须日期窗口双符。
const prodJob = (key, storeId, channel, {rc = 0, silent = false, preProduced = false, businessDay, artifactDay, windowKind, onRun} = {}) => {
  let produced = preProduced;
  return {
    businessKey: key, storeId, channel, businessDay,
    run: async () => {
      await onRun?.();
      if (!silent && rc === 0) produced = true;
      return {rc, output: `out:${key}`};
    },
    checkOriginal: async () => produced
      ? {state: "present", businessDay: artifactDay ?? businessDay, windowKind}
      : {state: "missing"},
  };
};

test("1328E 恢复复核: minRecoveryProbes=2 需连续两探达标,单探抖动不放行", async () => {
  const snaps = [LOW, OK, LOW, OK, OK]; // 单探 OK 后回落=抖动——须第二探确认
  let i = 0;
  const c = new H49CollectController(mkDeps(() => snaps[Math.min(i++, snaps.length - 1)], {minRecoveryProbes: 2, now: vnow()}));
  const r = await c.submit(job("k-rec"));
  assert.equal(r.status, "collected");
  assert.equal(i, 5); // 探针耗尽序列——证明等到连续第二次达标才放行
});

test("1328E 超时后查原件: 等待期原件已产出→recovered_original 不启动 run", async () => {
  let ran = 0;
  const c = new H49CollectController(mkDeps(() => LOW, {waitTimeoutMs: 20, now: vnow()}));
  const j = srcJob("k-timeout", "fiction-store", "fiction-ch", {
    original: {state: "present", businessDay: "2026-12-19"},
    businessDay: "2026-12-19",
    run: async () => { ran++; return {rc: 0}; },
  });
  const r = await c.submit(j);
  assert.equal(r.status, "recovered_original"); // 原件在=采信,不盲重
  assert.equal(ran, 0);
  const again = await c.submit(j);
  assert.equal(again.status, "duplicate"); // 已记 done——后续不重跑
});

test("1328E 静默失败闸: rc0 但 source_result 缺席→source_missing 不记 done;原件到位后补采采信", async () => {
  const c = new H49CollectController(mkDeps(() => OK));
  let runs = 0;
  const item = prodJob("k-silent", "fiction-store", "silent-ch", {
    silent: true, // 静默平台: 报 ok 不产出
    businessDay: "2026-12-19",
    onRun: () => { runs++; },
  });
  const a = await c.submit(item);
  assert.equal(a.status, "source_missing"); // rc0 不等于已采——原件缺席如实记
  assert.equal(c.needsRecheck("k-silent"), true);
  assert.equal(runs, 1);
  // 后处理核实原件由他路到位(换 checkOriginal 视角)→补采采信,不重跑
  const rep = await c.recollect([{...item, checkOriginal: async () => ({state: "present", businessDay: "2026-12-19"})}]);
  assert.equal(rep.outcomes[0].status, "recovered_original");
  assert.equal(runs, 1);
  assert.equal(rep.counts.recovered_original, 1);
});

test("1328E 回查件原件缺席→自动补采;查不清→hold 不盲重", async () => {
  let runsA = 0, runsB = 0;
  const c = new H49CollectController(mkDeps(() => OK));
  const a = await c.submit({...job("k-a"), run: async () => { runsA++; return {rc: 4}; }});
  const b = await c.submit({...job("k-b"), run: async () => { runsB++; return {rc: 7}; }});
  assert.equal(a.status, "needs_recheck");
  assert.equal(b.status, "needs_recheck");
  const rep = await c.recollect([
    prodJob("k-a", "fiction-store", "ch-a", {businessDay: "2026-12-19", onRun: () => { runsA++; }}), // 原件缺席→补采产出
    srcJob("k-b", "fiction-store", "ch-b", {original: "unknown", run: async () => { runsB++; return {rc: 0}; }}),
  ]);
  assert.equal(rep.outcomes[0].status, "collected"); // 原件证实缺席→回查成立→补采
  assert.equal(rep.outcomes[1].status, "needs_recheck"); // 查不清→保持 hold 不盲重
  assert.equal(runsA, 2);
  assert.equal(runsB, 1);
});

test("1328E 冻结路由: freezeRoute 后 submit/recollect 退让,解冻恢复", async () => {
  const c = new H49CollectController(mkDeps(() => OK));
  c.freezeRoute("fiction-store", "fiction-ch");
  const held = await c.submit(job("k-fz"));
  assert.equal(held.status, "route_frozen");
  const rep = await c.recollect([job("k-fz")]);
  assert.equal(rep.outcomes[0].status, "route_frozen");
  c.unfreezeRoute("fiction-store", "fiction-ch");
  const r = await c.submit(job("k-fz"));
  assert.equal(r.status, "collected");
});

test("1328E 补采计划: 按实体+渠道串行排序,批次去重,单项退让不中断", async () => {
  const order = [];
  const c = new H49CollectController(mkDeps(() => OK));
  const mk = (key, s, ch, rc = 0) => ({
    businessKey: key, storeId: s, channel: ch,
    run: async () => { order.push(key); return {rc}; },
  });
  const rep = await c.recollect([
    mk("s2|ch1|b", "s2", "ch1"),
    mk("s1|ch2|a", "s1", "ch2"),
    mk("s1|ch1|c", "s1", "ch1"),
    mk("s1|ch2|a", "s1", "ch2"), // 批次内重键
    mk("s1|ch1|bad", "s1", "ch1", 5), // 单项未知失败——退让,不中断
  ]);
  assert.deepEqual(rep.plan, ["s1|ch1|bad", "s1|ch1|c", "s1|ch2|a", "s1|ch2|a", "s2|ch1|b"]);
  assert.deepEqual(order, ["s1|ch1|bad", "s1|ch1|c", "s1|ch2|a", "s2|ch1|b"]); // 排序执行,重键不跑
  assert.equal(rep.counts.needs_recheck, 1); // 失败件记账退让
  assert.equal(rep.counts.duplicate, 1);
  assert.equal(rep.counts.collected, 3); // 后续项不受失败影响
});

test("1328E 五店恢复: 22 作业内存暂停→恢复复核→串行补采全量收回", async () => {
  // 第一班: 内存持续不足→22 件全部 resource_wait_timeout(单项退让,不启动 run)
  let runs = 0;
  const stores = ["fic-a", "fic-b", "fic-c", "fic-d", "fic-e"]; // 五店
  const chans = ["p1", "p2", "p3", "p4", "p5"];
  const items = [];
  for (let n = 0; n < 22; n++) {
    const s = stores[n % 5], ch = chans[Math.floor(n / 5) % 5];
    items.push(prodJob(`w${n}|${s}|${ch}`, s, ch, {onRun: () => { runs++; }}));
  }
  const c0 = new H49CollectController(mkDeps(() => LOW, {waitTimeoutMs: 10, now: vnow()}));
  const first = await Promise.all(items.map((it) => c0.submit(it)));
  assert.equal(first.filter((r) => r.status === "resource_wait_timeout").length, 22);
  assert.equal(runs, 0);
  // 恢复班: 内存回升——连续两探达标才放行(恢复复核)→串行补采 22 件全收
  let i = 0, active = 0, peak = 0;
  const snaps = [LOW, LOW, OK, OK]; // 先低,后连续两探达标
  const c = new H49CollectController(mkDeps(
    () => snaps[Math.min(i++, snaps.length - 1)],
    {waitTimeoutMs: 60, minRecoveryProbes: 2, now: vnow()},
  ));
  const rep = await c.recollect(items.map((it) => {
    let produced = false;
    return {
      businessKey: it.businessKey, storeId: it.storeId, channel: it.channel,
      businessDay: "2026-12-19",
      run: async () => {
        runs++; peak = Math.max(peak, ++active);
        await Promise.resolve(); active--;
        produced = true; // run 后原件已产出
        return {rc: 0, output: it.businessKey};
      },
      checkOriginal: async () => (produced
        ? {state: "present", businessDay: "2026-12-19"}
        : {state: "missing"}),
    };
  }));
  assert.equal(rep.counts.collected, 22);
  assert.equal(peak, 1); // 串行——无双跑
  assert.equal(runs, 22);
});

test("1328E 早班压力: 30店×10渠道混合态全量台账——已核/冻结/原件/静默/回查/暂停各归其位", async () => {
  // 虚构早班 300 项: 30 店 × 10 渠道;混合预置态验证计划分派
  const done = new Set(["fic-s01|ch-02|d1", "fic-s02|ch-02|d2"]); // 已核结果(与生成键对齐)
  const frozen = new Set(["fic-s03|ch-03"]);                        // 冻结路由
  // 1405E 复核修正: waitTimeoutMs=5 依赖真实时间在 300 项串行下抖动偶发超时——
  // 改注入可控时钟: 探测序列决定放行/超时(首个等待件 6 探达标放行,远早于 40 tick 上限)。
  const snaps = [LOW, LOW, LOW, LOW, OK]; // 前 4 探低内存,其后恢复
  let i = 0;
  const c = new H49CollectController(mkDeps(
    () => snaps[Math.min(i++, snaps.length - 1)],
    {minRecoveryProbes: 2, waitTimeoutMs: 40, done, frozenRoutes: frozen, now: vnow()},
  ));
  let active = 0, peak = 0, runs = 0;
  const items = [];
  for (let s = 1; s <= 30; s++) {
    for (let ch = 1; ch <= 10; ch++) {
      const store = `fic-s${String(s).padStart(2, "0")}`;
      const chan = `ch-${String(ch).padStart(2, "0")}`;
      const key = `${store}|${chan}|d${((s + ch) % 3) + 1}`;
      const silent = chan === "ch-09";   // ch-09 平台: rc0 但从不产出原件(静默失败)
      const heldU = s === 20 && ch === 8; // 一件查不清的回查件
      const it = prodJob(key, store, chan, {
        silent,
        preProduced: s === 5 && ch === 5, // 原件已由他路产出
        businessDay: "2026-12-19",
        onRun: async () => { runs++; peak = Math.max(peak, ++active); await Promise.resolve(); active--; },
      });
      if (heldU) it.checkOriginal = async () => "unknown"; // 原件无法核实
      items.push(it);
    }
  }
  // 预置两件 needs_recheck: s10/ch-05(可核实缺席)与 s20/ch-08(查不清)
  const rc1 = await c.submit({...items.find((x) => x.storeId === "fic-s10" && x.channel === "ch-05"), run: async () => { runs++; return {rc: 4}; }});
  const rc2 = await c.submit({...items.find((x) => x.storeId === "fic-s20" && x.channel === "ch-08"), run: async () => { runs++; return {rc: 7}; }});
  assert.equal(rc1.status, "needs_recheck");
  assert.equal(rc2.status, "needs_recheck");
  const rep = await c.recollect(items);
  assert.equal(rep.outcomes.length, 300); // 全量台账——无丢项
  assert.equal(peak, 1);                  // 串行管道无并发
  const ct = rep.counts;
  assert.equal(ct.duplicate, 2);          // 已核不重跑
  assert.equal(ct.route_frozen, 1);       // 冻结不重跑
  assert.equal(ct.recovered_original, 1); // s05/ch-05 原件在→采信
  assert.equal(ct.source_missing, 30);    // ch-09 静默平台 30 店全如实记
  assert.equal(ct.needs_recheck, 1);      // s20/ch-08 查不清→hold
  assert.equal(ct.collected, 265);        // 300-2重复-1冻结-1原件-30静默-1hold
  // 实际启动 run 的项: 265 收回 + 30 静默执行 + 2 预置 recheck 首跑
  assert.equal(runs, 297);
});

// ── 1341E 业务日核对: as_of-1 期望日/period_mismatch/直播误作日报/缺日期不走已完成 ──

const ASOF = "2026-12-20", DAY = "2026-12-19"; // as_of→期望业务日

test("1341E prevBusinessDay: as_of 减一,跨年跨月正确,非法输入 undefined", async () => {
  assert.equal(prevBusinessDay("2026-12-20"), "2026-12-19");
  assert.equal(prevBusinessDay("2027-01-01"), "2026-12-31"); // 跨年
  assert.equal(prevBusinessDay("2026-03-01"), "2026-02-28"); // 跨月
  assert.equal(prevBusinessDay("not-a-date"), undefined);
});

test("1341E 原件缺日期不走已完成: 日期相符才采信,缺日期 hold 不记 done", async () => {
  const c = new H49CollectController(mkDeps(() => OK, {asOf: () => ASOF}));
  const rep = await c.recollect([
    srcJob("k-dated", "s1", "ch1", {original: {state: "present", businessDay: DAY}}),
    srcJob("k-noday", "s1", "ch1", {original: {state: "present"}}),        // 结构化但缺日期
    srcJob("k-legacy", "s1", "ch1", {original: "present"}),               // 旧字符串形态=无日期信息
  ]);
  assert.equal(rep.outcomes[0].status, "recovered_original"); // 日期=as_of-1→采信
  assert.equal(rep.outcomes[1].status, "needs_recheck");      // 原件缺日期→不走已完成
  assert.equal(rep.outcomes[1].output, "original_date_missing");
  assert.equal(rep.outcomes[2].status, "needs_recheck");      // 旧形态同样从严
  assert.equal(c.needsRecheck("k-noday"), true);
  const done2 = await c.submit(job("k-noday2")); // 对照: 正常件不受影响
  assert.equal(done2.status, "collected");
});

test("1341E period_mismatch: 来源窗口日期不符→隔离不重跑,解除后按新原件重判", async () => {
  let runs = 0, artDay = "2026-12-18"; // 原件是错日——captured≠正确日期
  const c = new H49CollectController(mkDeps(() => OK, {asOf: () => ASOF}));
  const it = () => ({
    businessKey: "k-mis", storeId: "s1", channel: "ch1",
    run: async () => { runs++; return {rc: 0}; },
    checkOriginal: async () => ({state: "present", businessDay: artDay}),
  });
  const rep = await c.recollect([it()]);
  assert.equal(rep.outcomes[0].status, "source_isolated");
  assert.equal(rep.outcomes[0].reason, "period_mismatch");
  assert.equal(runs, 0);                       // 隔离不启动 run
  assert.equal(c.isIsolated("k-mis"), true);
  const rep2 = await c.recollect([it()]);      // 隔离粘性——未解除仍退让
  assert.equal(rep2.outcomes[0].status, "source_isolated");
  assert.equal(runs, 0);
  artDay = DAY;                                // 上游换正原件
  const rep3 = await c.recollect([it()]);
  assert.equal(rep3.outcomes[0].status, "source_isolated"); // 未 release 仍隔离
  c.releaseIsolated("k-mis");
  const rep4 = await c.recollect([it()]);
  assert.equal(rep4.outcomes[0].status, "recovered_original"); // 解除后按新原件采信
});

test("1341E 直播误作日报: windowKind=livestream→隔离 live_as_daily", async () => {
  const c = new H49CollectController(mkDeps(() => OK, {asOf: () => ASOF}));
  const rep = await c.recollect([
    srcJob("k-live", "s1", "ch-live", {
      original: {state: "present", businessDay: DAY, windowKind: "livestream"}, // 直播窗冒充日报
    }),
    srcJob("k-daily", "s1", "ch-daily", {
      original: {state: "present", businessDay: DAY, windowKind: "daily"},
    }),
  ]);
  // 计划按渠道字典序: ch-daily 在 ch-live 之前
  assert.equal(rep.outcomes[0].status, "recovered_original"); // 日报窗+日期符→采信
  assert.equal(rep.outcomes[1].status, "source_isolated");
  assert.equal(rep.outcomes[1].reason, "live_as_daily");
});

test("1341E run 后复核: rc0 但产出错日→隔离;同业务日同渠道分开重试", async () => {
  // 同业务日(DAY)同渠道(ch9)三件分开判: 采信/隔离/补采——互不牵连
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => OK, {asOf: () => ASOF}));
  const wrong = prodJob("k9-s2", "s2", "ch9", { // 跑完产出的原件是错日
    artifactDay: "2026-12-18", businessDay: DAY,
    onRun: () => { runs++; },
  });
  const rep = await c.recollect([
    srcJob("k9-s1", "s1", "ch9", {original: {state: "present", businessDay: DAY}}),
    wrong,
    prodJob("k9-s3", "s3", "ch9", {businessDay: DAY, onRun: () => { runs++; }}),
  ]);
  assert.deepEqual(rep.outcomes.map((o) => o.status),
    ["recovered_original", "source_isolated", "collected"]); // 同日同渠道分开重试各记其账
  assert.equal(rep.outcomes[1].reason, "period_mismatch");
  assert.equal(c.isIsolated("k9-s2"), true);
  assert.equal(runs, 2); // 隔离件预查拦下不跑;s3 补采跑
});

test("1341E 内存恢复后单路串行: 低内存暂停→复核放行→逐件日期核对峰值=1", async () => {
  let i = 0, active = 0, peak = 0, runs = 0;
  const snaps = [LOW, OK, OK]; // 首探低→连续两探达标(恢复复核)
  const c = new H49CollectController(mkDeps(
    () => snaps[Math.min(i++, snaps.length - 1)],
    {waitTimeoutMs: 60, minRecoveryProbes: 2, asOf: () => ASOF, now: vnow()},
  ));
  const items = ["s1", "s2", "s3"].map((s) => prodJob(`m|${s}`, s, "ch-m", {
    businessDay: DAY,
    onRun: async () => { runs++; peak = Math.max(peak, ++active); await Promise.resolve(); active--; },
  }));
  const rep = await c.recollect(items);
  assert.equal(rep.counts.collected, 3);
  assert.equal(peak, 1); // 恢复后仍单路串行
});

// ── 1400E 早班恢复: 物理可用达标但提交余量不足→HELD;分页生效后 slot 投影串行补采 ──
// 场景锚点: probe availableMb 达标但 commitHeadroomMb 不足 = BROWSER_MEMORY_HELD 确证未执行;
// 探针须有限且(配时戳上限时)新鲜;recoverSlotJobs 只放行确证未执行+无在途+未冻结+同营业日缺项。

const NOW = 1_700_000_000_000;
// 假时钟: 锚定真实时间推进——超时计数可前进,capturedAtMs=NOW 在测试时长内保持新鲜
const snap = (availableMb, commitHeadroomMb, capturedAtMs = NOW) => ({availableMb, commitHeadroomMb, capturedAtMs});
const HELD = {availableMb: 2210, commitHeadroomMb: 1200, capturedAtMs: NOW}; // 可用达标但余量不足
const FULL = {availableMb: 2210, commitHeadroomMb: 24360, capturedAtMs: NOW}; // 分页文件生效后

test("1400E 探针拒坏: 陈旧/缺失/非有限一律不放行", async () => {
  let ran = 0;
  const j = () => ({...job("kp"), run: async () => { ran++; return {rc: 0}; }});
  const over = {waitTimeoutMs: 20, probeMaxAgeMs: 30_000, now: vnow(NOW)};
  // 陈旧: 水位达标但时戳超龄
  let c = new H49CollectController(mkDeps(() => ({availableMb: 2210, commitHeadroomMb: 24360, capturedAtMs: NOW - 60_000}), over));
  assert.equal((await c.submit(j())).status, "resource_wait_timeout");
  // 缺时戳: 配上限后无时戳=缺失
  c = new H49CollectController(mkDeps(() => ({availableMb: 2210, commitHeadroomMb: 24360}), over));
  assert.equal((await c.submit(j())).status, "resource_wait_timeout");
  // 非有限: NaN/Infinity
  c = new H49CollectController(mkDeps(() => ({availableMb: NaN, commitHeadroomMb: 24360, capturedAtMs: NOW}), over));
  assert.equal((await c.submit(j())).status, "resource_wait_timeout");
  c = new H49CollectController(mkDeps(() => ({availableMb: Infinity, commitHeadroomMb: 24360, capturedAtMs: NOW}), over));
  assert.equal((await c.submit(j())).status, "resource_wait_timeout");
  // 缺失字段/探针抛错
  c = new H49CollectController(mkDeps(() => ({availableMb: 2210}), over));
  assert.equal((await c.submit(j())).status, "resource_wait_timeout");
  c = new H49CollectController(mkDeps(() => { throw new Error("probe_down"); }, over));
  assert.equal((await c.submit(j())).status, "resource_wait_timeout");
  // 新鲜达标→放行;且 resource_wait_timeout 均带 notExecuted 供持久化
  c = new H49CollectController(mkDeps(() => snap(2210, 24360), over));
  assert.equal((await c.submit(j())).status, "collected");
  c = new H49CollectController(mkDeps(() => HELD, over));
  const held = await c.submit(j());
  assert.equal(held.status, "resource_wait_timeout");
  assert.equal(held.notExecuted, true); // 确证未执行→主线存 BROWSER_MEMORY_HELD
  assert.equal(ran, 1); // 仅新鲜放行那次真正启动
});

test("1400E 资格门: 非HELD/无确证/在途/冻结/回查/跨日/四元重复/无runner 各记其因不盲重", async () => {
  const done = new Set(["done-key"]);
  const frozen = new Set(["s9|ch9"]);
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => FULL, {now: vnow(NOW), asOf: () => ASOF, done, frozenRoutes: frozen, waitTimeoutMs: 20}));
  // 预置回查与隔离
  await c.submit({...job("rc-key"), run: async () => ({rc: 4})});
  c.isolated ? null : null;
  const mk = (over) => ({
    businessKey: over.k, storeId: over.s ?? "s1", channel: over.ch ?? "ch1",
    module: over.m ?? "daily", businessDay: over.day ?? DAY,
    lastStatus: over.st ?? "BROWSER_MEMORY_HELD", notExecuted: over.ne ?? true,
  });
  const fac = (s) => s.businessKey === "no-run" ? undefined : {
    run: async () => { runs++; return {rc: 0, output: s.businessKey}; },
    checkOriginal: async () => (runs > 0 ? {state: "present", businessDay: DAY} : {state: "missing"}),
  };
  const rep = await c.recoverSlotJobs([
    mk({k: "ok-1"}),                                  // 合格→补采
    mk({k: "st-collected", st: "collected"}),         // 非HELD
    mk({k: "no-proof", ne: false}),                   // HELD但无确证
    mk({k: "no-proof2", ne: undefined}),              // HELD但缺证据字段
    mk({k: "done-key"}),                              // 已核
    mk({k: "fz", s: "s9", ch: "ch9"}),                // 冻结路由
    mk({k: "rc-key"}),                                // 回查中
    mk({k: "xday", day: "2026-12-18"}),               // 跨营业日
    ((it) => ({...it, businessDay: undefined}))(mk({k: "noday"})), // 缺营业日(asOf 已配)
    mk({k: "ok-1", s: "s1", ch: "ch1"}),              // 与 ok-1 同四元→重复
    mk({k: "no-run", s: "s7", ch: "ch7"}),            // 工厂无执行体(独立四元,不被防重先拦)
  ], fac);
  const byKey = Object.fromEntries(rep.outcomes.map((o) => [o.businessKey, o]));
  assert.equal(byKey["ok-1"].status, "collected");
  assert.equal(byKey["st-collected"].status, "slot_skipped");
  assert.equal(byKey["no-proof"].status, "slot_skipped");
  assert.equal(byKey["no-proof2"].status, "slot_skipped");
  assert.equal(byKey["done-key"].status, "duplicate");
  assert.equal(byKey["fz"].status, "route_frozen");
  assert.equal(byKey["rc-key"].status, "needs_recheck");
  assert.equal(byKey["xday"].status, "slot_skipped");
  assert.equal(byKey["xday"].reason, "business_day_mismatch:2026-12-18");
  assert.equal(byKey["noday"].reason, "business_day_missing");
  // 四元重复: 第二个 ok-1 入档 slot_skipped(两 outcomes 同键——按序后者)
  const dupTuple = rep.outcomes.filter((o) => o.businessKey === "ok-1" && o.status === "slot_skipped");
  assert.equal(dupTuple.length, 1);
  assert.match(dupTuple[0].reason, /same_slot_tuple:s1\|ch1\|daily\|2026-12-19/);
  assert.equal(byKey["no-run"].status, "slot_skipped");
  assert.equal(byKey["no-run"].reason, "no_runner_wired");
  assert.equal(runs, 1); // 仅合格件实跑
});

test("1400E 强制先回查: 部分结果/日期错位不走已完成,原件符采信不重跑", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => FULL, {now: vnow(NOW), asOf: () => ASOF, waitTimeoutMs: 20}));
  const rep = await c.recoverSlotJobs([
    {businessKey: "part-ok", storeId: "s1", channel: "ch1", module: "daily", businessDay: DAY, lastStatus: "BROWSER_MEMORY_HELD", notExecuted: true},
    {businessKey: "part-mis", storeId: "s2", channel: "ch1", module: "daily", businessDay: DAY, lastStatus: "BROWSER_MEMORY_HELD", notExecuted: true},
    {businessKey: "part-noday", storeId: "s3", channel: "ch1", module: "daily", businessDay: DAY, lastStatus: "BROWSER_MEMORY_HELD", notExecuted: true},
  ], (s) => ({
    run: async () => { runs++; return {rc: 0}; },
    checkOriginal: async () =>
      s.businessKey === "part-ok" ? {state: "present", businessDay: DAY}        // 部分结果实已齐→采信
        : s.businessKey === "part-mis" ? {state: "present", businessDay: "2026-12-18"} // 日期错位→隔离
        : {state: "present"},                                                   // 部分结果缺日期→不走已完成
  }));
  const byKey = Object.fromEntries(rep.outcomes.map((o) => [o.businessKey, o]));
  assert.equal(byKey["part-ok"].status, "recovered_original"); // 先回查命中→不重跑
  assert.equal(byKey["part-mis"].status, "source_isolated");
  assert.equal(byKey["part-mis"].reason, "period_mismatch");
  assert.equal(byKey["part-noday"].status, "needs_recheck");   // 缺日期不走已完成
  assert.equal(runs, 0); // 三者均未启动 run——回查先行
});

test("1400E 十路二十二项前后水位: HELD 全量投影→分页生效→恢复复核串行补采", async () => {
  // 前水位: 物理可用 2210≥1536 达标,提交余量 1200<3072 不足→22 项 HELD 未执行
  let runs = 0, active = 0, peak = 0;
  const c1 = new H49CollectController(mkDeps(() => HELD, {now: vnow(NOW), probeMaxAgeMs: 30_000, waitTimeoutMs: 15, asOf: () => ASOF}));
  const chans = Array.from({length: 10}, (_, i) => `ch-${String(i + 1).padStart(2, "0")}`);
  const slots = [];
  for (let n = 0; n < 22; n++) {
    // 十路渠道循环 + 模块按 n%3 散开——22 项四元(实体|平台|模块|日)全唯一
    const s = `fic-s${(n % 5) + 1}`, ch = chans[n % 10], m = `m${n % 3}`;
    slots.push({businessKey: `w${n}|${s}|${ch}|${m}`, storeId: s, channel: ch, module: m, businessDay: DAY});
  }
  // 第一班提交→全部 HELD(超时),notExecuted 证据写回持久投影
  const first = await Promise.all(slots.map((s) => c1.submit({
    businessKey: s.businessKey, storeId: s.storeId, channel: s.channel, businessDay: DAY,
    run: async () => { runs++; return {rc: 0}; },
    checkOriginal: async () => ({state: "missing"}),
  })));
  assert.equal(first.filter((r) => r.status === "resource_wait_timeout" && r.notExecuted === true).length, 22);
  assert.equal(runs, 0);
  const persisted = slots.map((s, i) => ({...s, lastStatus: "BROWSER_MEMORY_HELD", notExecuted: first[i].notExecuted === true}));
  // 后水位: 分页文件生效→commitHeadroom 回升;恢复复核连续两探
  let probes = 0;
  const snaps2 = [FULL, FULL, FULL];
  const c2 = new H49CollectController(mkDeps(
    () => snaps2[Math.min(probes++, snaps2.length - 1)],
    {now: vnow(NOW), probeMaxAgeMs: 30_000, waitTimeoutMs: 60, minRecoveryProbes: 2, asOf: () => ASOF},
  ));
  const produced = new Set();
  const rep = await c2.recoverSlotJobs(persisted, (s) => ({
    run: async () => {
      runs++; peak = Math.max(peak, ++active);
      await Promise.resolve(); active--;
      produced.add(s.businessKey);
      return {rc: 0, output: `collected:${s.businessKey}`};
    },
    checkOriginal: async () => produced.has(s.businessKey)
      ? {state: "present", businessDay: DAY}
      : {state: "missing"},
  }));
  assert.equal(rep.counts.collected, 22);
  assert.equal(peak, 1); // 内存恢复后单路串行
  assert.equal(runs, 22);
});

test("1400E 重启/双实例/过期锁不盲重: done 投影去重,持锁 capacity_busy", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "h49-slot-"));
  const lf = path.join(dir, "collect.lock");
  const done = new Set(["w0"]); // 重启前已核键投影
  // 实例A: 持锁模拟他进程在跑
  fs.writeFileSync(lf, "99999 other 0");
  const cBusy = new H49CollectController(mkDeps(() => FULL, {now: vnow(NOW), asOf: () => ASOF, lockFile: lf, waitTimeoutMs: 20, done}));
  let runs = 0;
  const states = [
    {businessKey: "w0", storeId: "s1", channel: "ch1", module: "daily", businessDay: DAY, lastStatus: "BROWSER_MEMORY_HELD", notExecuted: true},
    {businessKey: "w1", storeId: "s1", channel: "ch2", module: "daily", businessDay: DAY, lastStatus: "BROWSER_MEMORY_HELD", notExecuted: true},
  ];
  const fac = () => ({run: async () => { runs++; return {rc: 0}; }, checkOriginal: async () => ({state: "missing"})});
  const repBusy = await cBusy.recoverSlotJobs(states, fac);
  assert.equal(repBusy.outcomes[0].status, "duplicate"); // 已核投影→不盲重
  assert.equal(repBusy.outcomes[1].status, "capacity_busy"); // 过期/他持锁→退让不重跑
  assert.equal(runs, 0);
  // 重启实例B: 无锁,共享 done 投影→w0 仍去重,w1 补采
  fs.unlinkSync(lf);
  const c2 = new H49CollectController(mkDeps(() => FULL, {now: vnow(NOW), asOf: () => ASOF, lockFile: lf, waitTimeoutMs: 20, done}));
  const rep2 = await c2.recoverSlotJobs(states, () => ({
    run: async () => { runs++; return {rc: 0}; },
    checkOriginal: async () => (runs > 0 ? {state: "present", businessDay: DAY} : {state: "missing"}),
  }));
  assert.equal(rep2.outcomes[0].status, "duplicate");
  assert.equal(rep2.outcomes[1].status, "collected");
  assert.equal(runs, 1);
});

// ── 1405E 可控时钟边界与超时后回查防重(独立审计失稳复核) ──
// 根因: b42b573 早班压力用例 waitTimeoutMs:5 走真实 Date.now——串行批下微任务抖动可让
// 5ms 真窗口先于探测序列耗尽,偶发超时。修正: 全部时序用例注入 vnow 虚拟时钟——
// 超时/回升完全由探测序列决定;断言与生产门限不变。

test("1405E 可控时钟边界: 即时放行/末tick回升放行/平上限放行/超时——四态确定", async () => {
  // 正常: 首探即达标零等待
  let c = new H49CollectController(mkDeps(() => OK, {now: vnow()}));
  assert.equal((await c.submit(job("b-ok"))).status, "collected");

  // 末段边界: 第 39 探回升→waitedMs=39<40 放行(vnow: start=1,每迭代+1)
  let i1 = 0;
  c = new H49CollectController(mkDeps(
    () => [...Array(38).fill(LOW), OK, OK][Math.min(i1++, 39)],
    {waitTimeoutMs: 40, now: vnow()},
  ));
  assert.equal((await c.submit(job("b-edge"))).status, "collected");

  // 平上限边界: 第 40 探恰在 t=40 达标——streak 放行判定先于 timeout,仍放行
  let i2 = 0;
  c = new H49CollectController(mkDeps(
    () => [...Array(39).fill(LOW), OK][Math.min(i2++, 40)],
    {waitTimeoutMs: 40, now: vnow()},
  ));
  assert.equal((await c.submit(job("b-tie"))).status, "collected");

  // 超时边界: 第 41 探才回升——t=40 时仍 LOW,确定性超时且 run 未启动
  let i3 = 0, ran = 0;
  c = new H49CollectController(mkDeps(
    () => [...Array(40).fill(LOW), OK][Math.min(i3++, 41)],
    {waitTimeoutMs: 40, now: vnow()},
  ));
  const to = await c.submit({...job("b-to"), run: async () => { ran++; return {rc: 0}; }});
  assert.equal(to.status, "resource_wait_timeout");
  assert.equal(to.waitedMs, 41);      // 虚拟时钟确定性: 超时判定与取值两次 now() 调用
  assert.equal(to.notExecuted, true); // 确证未执行→可持久化 HELD
  assert.equal(ran, 0);
});

test("1405E 超时后回查与防重: timeout→恢复重提串行单跑→done 防重不盲重", async () => {
  let i = 0, runs = 0;
  const snaps = [...Array(40).fill(LOW), OK, OK]; // 首等待超时;其后探针达标
  const c = new H49CollectController(mkDeps(
    () => snaps[Math.min(i++, snaps.length - 1)],
    {waitTimeoutMs: 40, now: vnow()},
  ));
  const j = () => ({...job("to-1"), run: async () => { runs++; return {rc: 0}; }});
  const a = await c.submit(j());
  assert.equal(a.status, "resource_wait_timeout");
  assert.equal(a.notExecuted, true);
  assert.equal(runs, 0);
  assert.equal(c.needsRecheck("to-1"), false); // 超时=确证未执行,无需回查闸即可重提
  // 恢复后并发重提两件同键——inflight/done 防重: 管道内只跑一次
  const [b1, b2] = await Promise.all([c.submit(j()), c.submit(j())]);
  assert.equal(runs, 1);
  assert.deepEqual([b1.status, b2.status].sort(), ["collected", "duplicate"]);
  // 已核 done——再提不再跑
  assert.equal((await c.submit(j())).status, "duplicate");
  assert.equal(runs, 1);
});

// ── 1523E 波动水位(532~2681MB)单步调度: step() 对接原机逐 tick,连续稳定才放行一项 ──

test("1523E 短回升不误放: 孤立 OK 探不连放,回落即清零", async () => {
  let i = 0, runs = 0;
  const snaps = [OK, LOW, LOW, OK, OK, OK]; // 短回升: OK 被 LOW 隔开,末段才连达
  const c = new H49CollectController(mkDeps(
    () => snaps[Math.min(i++, snaps.length - 1)],
    {minRecoveryProbes: 2, now: vnow()},
  ));
  const j = () => ({...job("spike-1"), run: async () => { runs++; return {rc: 0}; }});
  const s1 = await c.step(j()); // OK → streak1 <2
  assert.equal(s1.status, "awaiting_stable");
  assert.equal(s1.probes, 1);
  const s2 = await c.step(j()); // LOW → 清零
  assert.equal(s2.status, "awaiting_stable");
  assert.equal(s2.probes, 0);
  const s3 = await c.step(j()); // LOW
  assert.equal(s3.status, "awaiting_stable");
  assert.equal(s3.probes, 0);
  const s4 = await c.step(j()); // OK → streak1(需2)
  assert.equal(s4.status, "awaiting_stable");
  assert.equal(s4.probes, 1);
  const s5 = await c.step(j()); // OK → streak2 达标→放行(锁内再探 OK#6)
  assert.equal(s5.status, "collected");
  assert.equal(runs, 1);
});

test("1523E 连续稳定放行一项: 探针数+minStableMs 双门,放行即清零重攒", async () => {
  let runs = 0, peak = 0, active = 0;
  const c = new H49CollectController(mkDeps(() => OK, {minRecoveryProbes: 2, minStableMs: 3, now: vnow()}));
  const j = (k) => ({...job(k), run: async () => { runs++; peak = Math.max(peak, ++active); active--; return {rc: 0}; }});
  // k1: t=1..4——探针门 step2 已满足,时长门 stableMs 0/1/2/3 → 第 4 步才放行
  const o = [];
  for (let n = 0; n < 4; n++) o.push(await c.step(j("s-a")));
  assert.deepEqual(o.map(x => x.status), ["awaiting_stable", "awaiting_stable", "awaiting_stable", "collected"]);
  assert.deepEqual(o.slice(0, 3).map(x => x.probes), [1, 2, 3]);
  // k2: 放行后清零重攒——又需完整时长窗,仍是 4 步才放行(只放行一项)
  const p = [];
  for (let n = 0; n < 4; n++) p.push(await c.step(j("s-b")));
  assert.deepEqual(p.map(x => x.status), ["awaiting_stable", "awaiting_stable", "awaiting_stable", "collected"]);
  assert.equal(runs, 2);
  assert.equal(peak, 1);
});

test("1523E 长期低水位: step 恒 awaiting_stable 无超时无占资源,回升后按缺项恢复", async () => {
  let i = 0, runs = 0;
  // 可重放水位: 先 8 拍全 LOW,其后持续 OK——与探测调用次序一一对应
  const snaps = [...Array(8).fill(LOW), ...Array(40).fill(OK)];
  const c = new H49CollectController(mkDeps(
    () => snaps[Math.min(i++, snaps.length - 1)],
    {minRecoveryProbes: 2, minStableMs: 3, now: vnow()},
  ));
  const k1 = "low-1";
  const j = () => ({...job(k1), run: async () => { runs++; return {rc: 0}; }});
  // 长期低水位逐 tick——全部 awaiting_stable,不产生 timeout/HELD,不写任何状态
  for (let n = 0; n < 8; n++) {
    const o = await c.step(j());
    assert.equal(o.status, "awaiting_stable");
    assert.equal(o.probes, 0);
  }
  assert.equal(runs, 0);
  assert.equal(c.needsRecheck(k1), false);  // 低水位零副作用——不占回查/隔离/已核
  assert.equal(c.isIsolated(k1), false);
  // 水位回升: 缺项仍在,继续 step 直至放行——不丢不重
  const tail = [];
  for (let n = 0; n < 8 && tail.at(-1)?.status !== "collected"; n++) tail.push(await c.step(j()));
  assert.equal(tail.at(-1).status, "collected");
  assert.equal(runs, 1);
});

test("1523E 30店×3渠道压力: 可重放波动水位下逐 tick 恢复,串行单跑无重复", async () => {
  // 可重放水位序列(532~2681MB 波动带): 周期 12 拍 = 6 拍低水位混合
  // (物理不足/提交不足/双不足) + 6 拍达标;按探测调用序模回放,确定性可复现。
  const LOW_MIX = [
    {availableMb: 532, commitHeadroomMb: 900},
    {availableMb: 1100, commitHeadroomMb: 1200},
    {availableMb: 2681, commitHeadroomMb: 2500}, // 物理达标但提交余量不足
    {availableMb: 900, commitHeadroomMb: 3100},  // 提交达标但物理不足
  ];
  const seq = [];
  for (let p = 0; p < 2; p++) seq.push(...LOW_MIX, ...LOW_MIX.slice(0, 2)); // 6 拍低水位
  seq.push(OK, OK, OK, OK, OK, OK); // 6 拍达标窗
  let pi = 0;
  const wave = () => seq[pi++ % seq.length];
  let runs = 0, peak = 0, active = 0, awaitN = 0;
  const c = new H49CollectController(mkDeps(wave, {minRecoveryProbes: 2, minStableMs: 2, now: vnow()}));
  // 30 店×3 渠道=90 项——同一主体多店: 实体+渠道+业务日四元各自独立成项
  const DAY = "2026-12-19";
  const jobs = [];
  for (let s = 0; s < 30; s++) for (const ch of ["ch-a", "ch-b", "ch-c"]) {
    jobs.push({
      businessKey: `s${s}|${ch}|daily|${DAY}`, storeId: `store-${s}`, channel: ch, businessDay: DAY,
      run: async () => { runs++; peak = Math.max(peak, ++active); await new Promise(r => setTimeout(r, 1)); active--; return {rc: 0}; },
    });
  }
  // 原机逐 tick 驱动: 待决项轮转 step——awaiting_stable 回队尾,终态记账
  const pending = [...jobs];
  const outcomes = [];
  let guard = 0;
  while (pending.length && guard++ < 20000) {
    const jb = pending.shift();
    const o = await c.step(jb);
    if (o.status === "awaiting_stable") { awaitN++; pending.push(jb); }
    else outcomes.push(o);
  }
  assert.equal(pending.length, 0, "低水位下不丢项——全部有终态");
  assert.equal(outcomes.length, 90);
  assert.equal(outcomes.filter(o => o.status === "collected").length, 90);
  assert.equal(awaitN > 0, true); // 稳定门真实生效——非一到 OK 即放
  assert.equal(runs, 90);
  assert.equal(peak, 1); // 串行管道单路——无并发双跑
});

test("1523E 重启去重: 新实例注入 done 投影,step 直判 duplicate 不重跑", async () => {
  const done = new Set();
  let runs = 0;
  const j = () => ({...job("rst-1"), run: async () => { runs++; return {rc: 0}; }});
  const c1 = new H49CollectController(mkDeps(() => OK, {minRecoveryProbes: 1, now: vnow(), done}));
  const o1 = await c1.step(j()); // minRecoveryProbes=1+minStableMs=0 → 首个 OK step 即放行
  assert.equal(o1.status, "collected");
  assert.equal(runs, 1);
  // 重启: 新控制器实例——稳定状态不持久需重攒,但 done 投影门先行拦截
  const c2 = new H49CollectController(mkDeps(() => OK, {minRecoveryProbes: 1, now: vnow(), done}));
  const o2 = await c2.step(j());
  assert.equal(o2.status, "duplicate");
  assert.equal(runs, 1);
});

// ── 1532E 反例修复: 同 tick 并发双提,前项未知失败后后排同键项不得重跑 ──

const PASS = {availableMb: 2000, commitHeadroomMb: 20000}; // 反例水位: 双门均达标

test("1532E 反例·step 双提: rc1 未知失败进待核,后排同键退让——run 只执行 1 次", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow()}));
  const j = () => ({...job("cx-1"), run: async () => { runs++; return {rc: 1}; }}); // 恒 rc1 无 notExecuted
  const [a, b] = await Promise.all([c.step(j()), c.step(j())]);
  assert.equal(runs, 1); // 修复核心: 前项未知失败后,后排同键不得重跑
  assert.equal(a.status, "needs_recheck");
  assert.equal(b.status, "needs_recheck"); // 管道内闸门如实记账——非 duplicate 也非重跑
  assert.equal(c.needsRecheck("cx-1"), true);
});

test("1532E 反例·submit 双提: 同一漏洞在阻塞路径同样封堵", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow()}));
  const j = () => ({...job("cx-2"), run: async () => { runs++; return {rc: 1}; }});
  const [a, b] = await Promise.all([c.submit(j()), c.submit(j())]);
  assert.equal(runs, 1);
  assert.equal(a.status, "needs_recheck");
  assert.equal(b.status, "needs_recheck");
});

test("1532E step+submit 混合并发: 同键跨入口双提只跑一次", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow()}));
  const j = () => ({...job("mix-1"), run: async () => { runs++; return {rc: 1}; }});
  const [a, b] = await Promise.all([c.step(j()), c.submit(j())]);
  assert.equal(runs, 1);
  assert.deepEqual([a.status, b.status], ["needs_recheck", "needs_recheck"]);
  // 反序亦同——submit 先入管道
  let runs2 = 0;
  const c2 = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow()}));
  const j2 = () => ({...job("mix-2"), run: async () => { runs2++; return {rc: 1}; }});
  const [x, y] = await Promise.all([c2.submit(j2()), c2.step(j2())]);
  assert.equal(runs2, 1);
  assert.deepEqual([x.status, y.status], ["needs_recheck", "needs_recheck"]);
});

test("1532E 异常保留待核: run 抛错→needs_recheck 不向上抛出,回查前重提被拦", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow()}));
  const j = () => ({...job("err-1"), run: async () => { runs++; if (runs === 1) throw new Error("boom"); return {rc: 0}; }});
  const a = await c.step(j()); // 不 reject——异常如实记账
  assert.equal(a.status, "needs_recheck");
  assert.match(a.output, /^run_error:/);
  assert.equal(c.needsRecheck("err-1"), true);
  const b = await c.step(j()); // 待核闸拦截——不重跑
  assert.equal(b.status, "needs_recheck");
  assert.equal(runs, 1);
  c.markRechecked("err-1");
  const d = await c.step(j()); // 回查后放行
  assert.equal(d.status, "collected");
  assert.equal(runs, 2);
});

test("1532E 排到复核: 入队后冻结/外部写 done——管道内闸门拦截不跑", async () => {
  let runs = 0;
  const done = new Set();
  const c = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow(), done}));
  const j = (k) => ({...job(k), run: async () => { runs++; return {rc: 0}; }});
  // 冻结在入队后、exec 前登记——同步门已过,管道内闸门必须截住
  const p1 = c.step(j("q-frz"));
  c.freezeRoute("fiction-store", "fiction-ch");
  const o1 = await p1;
  assert.equal(o1.status, "route_frozen");
  assert.equal(runs, 0);
  c.unfreezeRoute("fiction-store", "fiction-ch");
  // done 为注入共享集——外部写入后,排到项直判 duplicate
  const p2 = c.step(j("q-done"));
  done.add("q-done");
  const o2 = await p2;
  assert.equal(o2.status, "duplicate");
  assert.equal(runs, 0);
});

test("1532E/H51E1 重启恢复: NEEDS_RECHECK 投影强制先回查——查不清 hold 不盲重", async () => {
  const done = new Set();
  let runs = 0;
  const c1 = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow(), done}));
  const j = () => ({...job("rst-rc"), storeId: "st-1", channel: "ch-x",
    run: async () => { runs++; return {rc: 1}; }});
  const a = await c1.step(j());
  assert.equal(a.status, "needs_recheck");
  assert.equal(runs, 1);
  // 重启: 新实例;待核键按持久投影 lastStatus=NEEDS_RECHECK——H51E1 准入并播种回查集,
  // 强制先查原件; 本例未接 checkOriginal(查不清)→hold 待核,绝不盲重跑
  const c2 = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow(), done, asOf: () => "2026-12-20"}));
  const rep = await c2.recoverSlotJobs([{
    businessKey: "rst-rc", storeId: "st-1", channel: "ch-x", module: "daily",
    businessDay: "2026-12-19", lastStatus: "NEEDS_RECHECK", notExecuted: false,
  }], (s) => ({run: async () => { runs++; return {rc: 0}; }}));
  assert.equal(rep.outcomes[0].status, "needs_recheck"); // 回查通路成立——非跳过也非盲重
  assert.equal(runs, 1); // 未重跑
  assert.equal(c2.needsRecheck("rst-rc"), true); // 播种生效——step/submit 同步门同拦
});

test("1532E 明确未执行才可重试: notExecuted 直重试,裸 rc1 待核拦截", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow()}));
  // 显式 notExecuted——resource_failed 不进待核,可直接重试
  const j1 = () => ({...job("ne-ok"), run: async () => { runs++; return runs === 1 ? {rc: 1, notExecuted: true} : {rc: 0}; }});
  const a = await c.step(j1());
  assert.equal(a.status, "resource_failed");
  assert.equal(c.needsRecheck("ne-ok"), false);
  const b = await c.step(j1());
  assert.equal(b.status, "collected");
  assert.equal(runs, 2);
  // 裸 rc1——未知失败进待核,重提被拦
  let runs2 = 0;
  const j2 = () => ({...job("ne-no"), run: async () => { runs2++; return {rc: 1}; }});
  const x = await c.step(j2());
  assert.equal(x.status, "needs_recheck");
  const y = await c.step(j2());
  assert.equal(y.status, "needs_recheck");
  assert.equal(runs2, 1); // 未回查不重跑
});

// ── H51E1 接口核对: 跨重启回查未知结果 / 在途与 rc2 区分 / 不按整批成功 ──

test("H51E1 跨重启回查未知: NEEDS_RECHECK 投影三态——缺席转补采/在证采信/查不清 hold", async () => {
  // 三键同批: absent=证实未产出可补采; present+日期符=采信不重跑; unknown=查不清 hold。
  // 另加错日期键验证隔离。全程模拟重启后(内存态清零,仅靠投影+checkOriginal 钩子)。
  let runs = 0;
  const probes = {
    "unk-absent": {state: "missing"},
    "unk-present": {state: "present", businessDay: DAY},
    "unk-murky": {state: "unknown"},
    "unk-wrongday": {state: "present", businessDay: "2026-12-18"},
  };
  const c = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow(), asOf: () => ASOF}));
  const mk = (k) => ({
    businessKey: k, storeId: "st", channel: `ch-${k}`, module: "daily",
    businessDay: DAY, lastStatus: "NEEDS_RECHECK", notExecuted: false,
  });
  const produced = new Set(); // checkOriginal 须反映 run 实际产出——静默闸语义
  const rep = await c.recoverSlotJobs(
    [mk("unk-absent"), mk("unk-present"), mk("unk-murky"), mk("unk-wrongday")],
    (s) => ({
      run: async () => { runs++; produced.add(s.businessKey); return {rc: 0, output: s.businessKey}; },
      checkOriginal: async () => produced.has(s.businessKey) ? {state: "present", businessDay: DAY} : probes[s.businessKey],
    }),
  );
  const byKey = Object.fromEntries(rep.outcomes.map((o) => [o.businessKey, o]));
  assert.equal(byKey["unk-absent"].status, "collected");       // 回查成立(证实未产出)→补采
  assert.equal(byKey["unk-present"].status, "recovered_original"); // 在证双符→采信记 done
  assert.equal(byKey["unk-murky"].status, "needs_recheck");    // 查不清→hold 不盲重
  assert.equal(byKey["unk-wrongday"].status, "source_isolated"); // 日期错位→隔离
  assert.equal(byKey["unk-wrongday"].reason, "period_mismatch");
  assert.equal(runs, 1); // 仅 absent 键补采执行——不按整批成功,也不全量重跑
  assert.equal(rep.counts.collected, 1);
  assert.equal(rep.counts.recovered_original, 1);
  assert.equal(rep.counts.needs_recheck, 1);
  assert.equal(rep.counts.source_isolated, 1);
  // 采信与隔离键不再重复执行
  assert.equal(c.needsRecheck("unk-present"), false);
  assert.equal(c.isIsolated("unk-wrongday"), true);
});

test("H51E1 在途与失败 rc2 区分: RUNNING 投影跳过不触碰,rc2 未知进待核不按成功", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow(), asOf: () => ASOF}));
  // 生产在途: M 队列 pending 项(lease/owner 持握)投影为 RUNNING——资格门跳过,不触碰不重复
  const rep = await c.recoverSlotJobs([{
    businessKey: "inflight-1", storeId: "st", channel: "ch-a", module: "daily",
    businessDay: DAY, lastStatus: "RUNNING", notExecuted: false,
  }], (s) => ({run: async () => { runs++; return {rc: 0}; }}));
  assert.equal(rep.outcomes[0].status, "slot_skipped");
  assert.match(rep.outcomes[0].reason, /state:RUNNING/); // 在途如实区分记账
  assert.equal(runs, 0);
  // rc2(M 队列 CLI 阻断/失败退出码): 无 notExecuted 证据——未知失败进待核,不当成功不盲重
  const rc2 = await c.submit({...job("rc2-1"), run: async () => { runs++; return {rc: 2, output: '{"ok":false,"blocked":true}'}; }});
  assert.equal(rc2.status, "needs_recheck");
  assert.equal(c.needsRecheck("rc2-1"), true);
  const blocked = await c.submit({...job("rc2-1"), run: async () => { runs++; return {rc: 0}; }});
  assert.equal(blocked.status, "needs_recheck"); // 未回查重提被拦
  // runner 翻译前置阻断(确证未执行)后: notExecuted 证据→resource_failed 可直重试
  const rc2ne = await c.submit({...job("rc2-2"), run: async () => { runs++; return {rc: 2, notExecuted: true, output: '{"ok":false,"blocked":true,"reason":"missing keyFile"}'}; }});
  assert.equal(rc2ne.status, "resource_failed");
  assert.equal(c.needsRecheck("rc2-2"), false); // 前置阻断确证未执行——不受待核闸拦
});

test("H51E1 整批不按成功: 混合结局逐键记账,counts 分布即证据", async () => {
  let runs = 0;
  const c = new H49CollectController(mkDeps(() => PASS, {minRecoveryProbes: 1, now: vnow(), asOf: () => ASOF}));
  const mk = (k, st, ne) => ({
    businessKey: k, storeId: "st", channel: `ch-${k}`, module: "daily",
    businessDay: DAY, lastStatus: st, notExecuted: ne,
  });
  const produced2 = new Set();
  const rep = await c.recoverSlotJobs([
    mk("mix-ok", "BROWSER_MEMORY_HELD", true),     // 合格补采
    mk("mix-rc2", "BROWSER_MEMORY_HELD", true),    // 补采但 rc2 未知→待核
    mk("mix-inflight", "RUNNING", false),          // 在途跳过
    mk("mix-done", "collected", false),            // 已成跳过
  ], (s) => ({
    run: async () => { runs++; const rc = s.businessKey === "mix-rc2" ? 2 : 0; if (rc === 0) produced2.add(s.businessKey); return {rc}; },
    checkOriginal: async () => produced2.has(s.businessKey) ? {state: "present", businessDay: DAY} : {state: "missing"},
  }));
  // 逐键结局各异——无整批成功语义;counts 分布=混合证据
  assert.equal(rep.counts.collected, 1);
  assert.equal(rep.counts.needs_recheck, 1);
  assert.equal(rep.counts.slot_skipped, 2);
  assert.equal(rep.outcomes.length, 4);
  const byKey = Object.fromEntries(rep.outcomes.map((o) => [o.businessKey, o]));
  assert.equal(byKey["mix-ok"].status, "collected");
  assert.equal(byKey["mix-rc2"].status, "needs_recheck");
  assert.equal(byKey["mix-inflight"].status, "slot_skipped");
  assert.equal(byKey["mix-done"].status, "slot_skipped");
  assert.equal(runs, 2); // 仅两件合格 HELD 进入执行——在途与已成未被触碰
});
