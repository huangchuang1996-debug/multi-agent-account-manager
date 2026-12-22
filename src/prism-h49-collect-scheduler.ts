// H49 1802E 采集调度器接线 + 宿主绑定契约(M 持有宿主侧)。
// 本模块把逐 tick 调度循环接到 H49CollectController.step——控制器本体不复制、门限不改:
//   1536MB 物理可用 + 3072MB 提交余量双门、minRecoveryProbes/minStableMs 稳定门原样生效。
// ingest: slot 持久态投影经 controller.slotAdmission 公共资格门准入(与 recoverSlotJobs
//   同一套,不双份逻辑),准入项入待决队列,拒绝项如实记账返回。
// tick: 每 tick 对待决队列轮转一遍 step——awaiting_stable/capacity_busy/resource_failed
//   (均有未执行证据)回队尾下 tick 续排;其余终态退休并 persistOutcome 落账。
//   重复 tick 合并: 前一 tick 未结束时再调用返回同一 Promise,不双驱动。
// 重启安全链: 宿主持久层把 outcome.status 落为 slot.lastStatus——恢复时仅
//   BROWSER_MEMORY_HELD+notExecuted 准入,其余态(含成功/未知/部分结果)资格门跳过不盲重。
//
// ── M(宿主方)绑定契约义务 ──
//   1. probe 必须返回真实物理可用+提交余量,且携带 capturedAtMs 时戳(供 probeMaxAgeMs
//      拒陈旧/采样空洞);内存/磁盘探针缺失、抛错或非有限一律视为不达标。
//   2. minRecoveryProbes≥2 多探针 + minStableMs 稳定时长——单探针零时长仅为测试压缩形态。
//   3. lockFile: 多实例或与原任务并存时必配——进程内串行管道不防跨实例并发。
//   4. persistOutcome 幂等落账(键 businessKey)并把 status 写回 slot 持久态——重启后
//      恢复完全依赖此投影;不落账=重启后失去防重依据。
//   5. done/frozenRoutes 为注入共享集——宿主恢复时注入已核键投影与撤权登记。
//   6. makeJob 返回真实采集执行体 run 与原件核查钩子 checkOriginal(须携 businessDay/
//      windowKind,只回 "present" 按缺日期 hold)。
//
// H51E2 消费归并: 原任务批级返回码(如早班 rc2)不进入调度——只按逐作业投影消费。
//   ingest 先按 (营业日,门店,平台,模块) 归并,同元组按 完成>在途>隔离/冻结>待查>确证未执行
//   取定性,高位压住低位: 已完成元组的重试残留不重跑,待查元组的 HELD 重试不盲重,
//   确证未执行只放行一个代表。跨批同理——已入队代表遇同元组更高位信号即撤回(执行中不撤回,
//   新记录一律退让)。营业日翻转时旧日待决项出队不执行、不覆写台账,不占新日元组。
//   宿主按义务 4 原样回写 outcome.status 时,小写 needs_recheck/source_missing 同归待查;
//   交 recoverSlotJobs 批入口前须经 normalizeSlotState 归一为 NEEDS_RECHECK。

import {
  H49CollectController,
  collectSlotKey,
  prevBusinessDay,
} from "./prism-h49-collect-controller.js";
import type {
  CollectJob,
  CollectOutcome,
  CollectControllerDeps,
  SlotJobState,
  SlotJobFactory,
} from "./prism-h49-collect-controller.js";
import {
  IsolatedCollectQueues,
  TIMEOUT_SAMPLE_SECS,
  classifyCollectQueue,
} from "./prism-ops-collect-queues.js";

export interface TickReport {
  tickId: number;               // 单调递增 tick 序号——重复 tick 合并时同号
  stepped: number;              // 本 tick 步进的待决项数
  terminal: CollectOutcome[];   // 本 tick 退休的终态(已落账)
  requeued: number;             // 回队尾续排数(awaiting_stable/capacity_busy/resource_failed)
  pendingKeys: string[];        // 末态仍待决的业务键——宿主观测/干预用
  evicted: CollectOutcome[];    // H51E2 营业日翻转出队项(不落账,台账保留原 HELD 证据)
}

export interface CollectSchedulerDeps {
  controller: H49CollectController;
  makeJob: SlotJobFactory;
  persistOutcome?: (o: CollectOutcome) => void | Promise<void>; // 终态幂等落账(契约义务 4)
  expectedDay?: () => string | undefined;                       // 期望营业日供给(as_of-1)
  isDone?: (businessKey: string) => boolean;                    // H51E2 已核键(与控制器共享 done 集)
  freeDiskGib?: () => number | undefined;                       // D03/F03/H03: 补采队列 40GiB 磁盘预留探针；缺失/异常对历史补采 fail-closed
  availableGib?: () => number | undefined;                      // 兼容旧调用名：语义同 freeDiskGib，绝不可用浏览器内存冒充
  now?: () => number;
}

// 未执行证据确凿、下 tick 续排的态——其余一律终态退休。
const REQUEUE_STATUSES = new Set<CollectOutcome["status"]>(["awaiting_stable", "capacity_busy", "resource_failed"]);

// H51E2 投影定性: 兼认投影词与宿主原样回写的 outcome 词。
export type SlotClass = "done" | "occupied" | "blocked" | "unknown" | "held" | "other";
const CLASS_BY_STATUS: Record<string, SlotClass> = {
  collected: "done", recovered_original: "done",
  RUNNING: "occupied", duplicate: "occupied",
  source_isolated: "blocked", route_frozen: "blocked",
  NEEDS_RECHECK: "unknown", needs_recheck: "unknown", source_missing: "unknown",
};
// 同元组优先级: 高位存在即压住低位——完成>在途>隔离/冻结>待查>确证未执行。
const PRECEDENCE: SlotClass[] = ["done", "occupied", "blocked", "unknown", "held"];

export function slotClass(s: SlotJobState): SlotClass {
  return CLASS_BY_STATUS[s.lastStatus]
    ?? (s.lastStatus === "BROWSER_MEMORY_HELD" && s.notExecuted === true ? "held" : "other");
}

// 未知结果归一为 NEEDS_RECHECK——controller.slotAdmission/recoverSlotJobs 只认此词。
export function normalizeSlotState(s: SlotJobState): SlotJobState {
  return slotClass(s) === "unknown" && s.lastStatus !== "NEEDS_RECHECK"
    ? { ...s, lastStatus: "NEEDS_RECHECK", notExecuted: false } : s;
}

export class H49CollectScheduler {
  private deps: CollectSchedulerDeps;
  private pending: SlotJobState[] = [];
  private tuples = new Set<string>();        // 四元防重——跨多次 ingest 持久
  private admitted = new Set<string>();      // 已准入键——同键不重复入队
  private active = new Map<string, { key: string; stepping: boolean }>(); // H51E2 元组→在队/执行中代表
  private tickInflight: Promise<TickReport> | null = null;
  private tickSeq = 0;
  private queues = new IsolatedCollectQueues();
  private startedAt = new Map<string, number>();

  constructor(deps: CollectSchedulerDeps) {
    this.deps = deps;
  }

  // slot 投影摄入(H51E2 消费点): 同键去重→按元组归并→每元组至多一个代表过公共资格门。
  // 拒绝/归并/撤回/跨日出队项如实记账返回;准入代表入待决队列。
  ingest(states: SlotJobState[]): CollectOutcome[] {
    const out = this.evictStale();
    const day = this.deps.expectedDay?.();
    const groups = new Map<string, SlotJobState[]>();
    const seen = new Set<string>();
    for (const s of states) {
      if (seen.has(s.businessKey)) {
        out.push({ businessKey: s.businessKey, status: "duplicate" });
        continue;
      }
      seen.add(s.businessKey);
      const t = collectSlotKey(s);
      const g = groups.get(t);
      if (g) g.push(s); else groups.set(t, [s]);
    }
    for (const [t, members] of groups) out.push(...this.resolveGroup(t, members, day));
    return out;
  }

  private resolveGroup(t: string, members: SlotJobState[], day: string | undefined): CollectOutcome[] {
    const out: CollectOutcome[] = [];
    const isDone = this.deps.isDone ?? (() => false);
    const cls = (s: SlotJobState): SlotClass => (isDone(s.businessKey) ? "done" : slotClass(s));
    const sorted = [...members].sort((a, b) => (a.businessKey < b.businessKey ? -1 : a.businessKey > b.businessKey ? 1 : 0));
    const groupClass = PRECEDENCE.find((c) => sorted.some((s) => cls(s) === c));
    const ctl = this.deps.controller;
    if (!groupClass) {
      // 无可准入信号: 逐条按公共门原因记账(此类必在状态门被拒,无副作用)。
      for (const s of sorted) {
        const g = ctl.slotAdmission(s, day, this.tuples);
        if (g) out.push(g);
      }
      return out;
    }
    const def = sorted.find((s) => cls(s) === groupClass) as SlotJobState;
    const skip = (except: Set<string>, reason: string) => {
      for (const s of sorted) if (!except.has(s.businessKey)) out.push({ businessKey: s.businessKey, status: "slot_skipped", reason });
    };
    const act = this.active.get(t);
    if (act && (act.stepping || groupClass === "held" || def.businessKey === act.key)) {
      // 执行中不撤回;或新信号不高于在队代表——新记录一律退让,在队代表记 duplicate。
      const why = act.stepping ? "active" : groupClass;
      for (const s of sorted) out.push(s.businessKey === act.key
        ? { businessKey: s.businessKey, status: "duplicate" }
        : { businessKey: s.businessKey, status: "slot_skipped", reason: `tuple_${why}:${act.key}` });
      return out;
    }
    const except = new Set<string>();
    if (act) {
      // 在队未执行代表被更高位信号压住——撤回,不步进不落账。
      this.active.delete(t);
      this.pending = this.pending.filter((s) => s.businessKey !== act.key);
      if (groupClass === "unknown") this.tuples.delete(t); // 让待查代表接管元组
      out.push({ businessKey: act.key, status: "slot_skipped", reason: `withdrawn:tuple_${groupClass}:${def.businessKey}` });
      except.add(act.key);
    }
    if (groupClass !== "unknown" && groupClass !== "held") {
      except.add(def.businessKey);
      out.push(CLASS_BY_STATUS[def.lastStatus]
        ? { businessKey: def.businessKey, status: "slot_skipped", reason: `state:${def.lastStatus}` }
        : { businessKey: def.businessKey, status: "duplicate" });
      skip(except, `tuple_${groupClass}:${def.businessKey}`);
      return out;
    }
    const rep = groupClass === "unknown" ? normalizeSlotState(def) : def;
    except.add(rep.businessKey);
    const g = this.admitted.has(rep.businessKey)
      ? { businessKey: rep.businessKey, status: "duplicate" as const }
      : ctl.slotAdmission(rep, day, this.tuples);
    if (g) {
      out.push(g);
    } else {
      this.admitted.add(rep.businessKey);
      this.pending.push(rep);
      this.active.set(t, { key: rep.businessKey, stepping: false });
      const kind = classifyCollectQueue(rep.lastStatus, rep.notExecuted);
      this.queues.enqueue({
        id: rep.businessKey,
        storeId: rep.storeId,
        routeId: `${rep.storeId}|${rep.channel}`,
        kind,
        checkpoint: this.queues.resume(`${rep.storeId}|${rep.channel}`) ?? "start",
        elapsedSecs: 0,
      });
    }
    skip(except, `tuple_${groupClass}:${rep.businessKey}`);
    return out;
  }

  // H51E2 跨日: 期望营业日翻转后旧日待决项出队——不执行、不落账(台账保留 HELD 证据),释放元组。
  private evictOne(t: string, s: SlotJobState): CollectOutcome {
    if (this.active.get(t)?.key === s.businessKey) this.active.delete(t);
    this.tuples.delete(t);
    return { businessKey: s.businessKey, status: "slot_skipped", reason: `day_rolled:${s.businessDay ?? "missing"}` };
  }

  private evictStale(): CollectOutcome[] {
    const day = this.deps.expectedDay?.();
    if (day === undefined) return [];
    const out: CollectOutcome[] = [];
    this.pending = this.pending.filter((s) => {
      if (s.businessDay === day) return true;
      out.push(this.evictOne(collectSlotKey(s), s));
      return false;
    });
    return out;
  }

  pendingCount(): number {
    return this.pending.length;
  }

  // 调度入口(宿主每节拍调用一次): 重复 tick 合并——在途 tick 未完结时返回同一 Promise,
  // 不双驱动不双跑。tick 内对待决队列轮转一遍: 每项至多 step 一次,awaiting/占锁/显式未执行
  // 回队尾续排,终态退休落账。无内部循环无忙等——节拍完全由宿主控制。
  tick(): Promise<TickReport> {
    if (this.tickInflight) return this.tickInflight;
    const p = this.runTick();
    this.tickInflight = p;
    p.then(
      () => { if (this.tickInflight === p) this.tickInflight = null; },
      () => { if (this.tickInflight === p) this.tickInflight = null; },
    );
    return p;
  }

  // H03: 磁盘余量是独立真实探针。回调缺失、返回 undefined/NaN 或抛错都不得按 40GiB 默认放行；
  // 队列层收到 NaN 后只对 timeout_recapture fail-closed，十分钟增量不受此门拖住。
  private diskAvailableGib(): number {
    let value: number | undefined;
    try {
      value = this.deps.freeDiskGib?.();
    } catch {
      return Number.NaN;
    }
    if (value === undefined) {
      try {
        value = this.deps.availableGib?.();
      } catch {
        return Number.NaN;
      }
    }
    return typeof value === "number" && Number.isFinite(value) ? value : Number.NaN;
  }

  private async runTick(): Promise<TickReport> {
    const tickId = ++this.tickSeq;
    const evicted = this.evictStale();
    const batch = this.pending.splice(0); // 快照: tick 期间的摄入/撤回不扰动本轮
    const terminal: CollectOutcome[] = [];
    let stepped = 0, requeued = 0;
    const now = this.deps.now?.() ?? Date.now();
    for (const job of [...this.queues.timeoutRecapture, ...this.queues.tenMinuteIncremental]) {
      const started = this.startedAt.get(job.id);
      if (started) job.elapsedSecs = Math.max(0, Math.floor((now - started) / 1000));
    }
    const availableGib = this.diskAvailableGib();
    const queueTick = this.queues.tick(now, { availableGib });
    for (const s of batch) {
      const t = collectSlotKey(s);
      const act = this.active.get(t);
      if (act?.key !== s.businessKey) continue; // 已被归并撤回(撤回时已记账)——不步进
      const day = this.deps.expectedDay?.();
      if (day !== undefined && s.businessDay !== day) {
        evicted.push(this.evictOne(t, s)); // tick 途中营业日翻转
        continue;
      }
      const queued = [...this.queues.timeoutRecapture, ...this.queues.tenMinuteIncremental].find((job) => job.id === s.businessKey);
      if (queued?.status === "timed_out" || (queued && queued.elapsedSecs >= TIMEOUT_SAMPLE_SECS)) {
        this.pending.push(s);
        requeued++;
        continue;
      }
      if (queued?.kind === "timeout_recapture" && queueTick.blocked.some((item) => item.id === s.businessKey)) {
        this.pending.push(s);
        requeued++;
        continue;
      }
      if (!this.startedAt.has(s.businessKey)) this.startedAt.set(s.businessKey, now);
      const f = this.deps.makeJob(s);
      if (!f || typeof f.run !== "function") {
        this.active.delete(t);
        terminal.push({ businessKey: s.businessKey, status: "slot_skipped", reason: "no_runner_wired" });
        continue;
      }
      const job: CollectJob = {
        businessKey: s.businessKey, storeId: s.storeId, channel: s.channel,
        businessDay: s.businessDay, run: f.run, checkOriginal: f.checkOriginal,
      };
      act.stepping = true;
      stepped++;
      const o = await this.deps.controller.step(job); // 串行管道内至多放行一项——稳定门在控制器
      act.stepping = false;
      if (REQUEUE_STATUSES.has(o.status)) {
        // 未执行证据确凿——不丢项不退休,下 tick 续排。
        this.pending.push(s);
        requeued++;
        continue;
      }
      this.active.delete(t);
      terminal.push(o);
      if (this.deps.persistOutcome) await this.deps.persistOutcome(o);
    }
    return { tickId, stepped, terminal, requeued, evicted, pendingKeys: this.pending.map((s) => s.businessKey) };
  }
}

// ── M(宿主方)绑定契约: 接线入参即义务清单,语义见文件头契约条 ──
export interface CollectHostBinding {
  probe: CollectControllerDeps["probe"];                        // 义务1: 真实水位+capturedAtMs
  makeJob: SlotJobFactory;                                      // 义务6: 执行体+原件核查钩子
  persistOutcome?: (o: CollectOutcome) => void | Promise<void>; // 义务4: 终态幂等落账
  asOf?: () => string;
  done?: Set<string>;                                           // 义务5: 重启已核键投影
  frozenRoutes?: Set<string>;                                   // 义务5: 撤权登记共享集
  lockFile?: string;                                            // 义务3: 多实例/原任务并存必配
  probeMaxAgeMs?: number;                                       // 义务1: 采样新鲜度上限——建议必配
  minRecoveryProbes?: number;                                   // 义务2: ≥2
  minStableMs?: number;                                         // 义务2: 按抖动窗
  waitPollMs?: number;
  waitTimeoutMs?: number;
  freeDiskGib?: () => number | undefined;                       // 可选真实磁盘余量探针；缺失对历史补采 fail-closed
  availableGib?: () => number | undefined;                      // D03 兼容调用名；语义同 freeDiskGib
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface WiredCollect {
  controller: H49CollectController;
  scheduler: H49CollectScheduler;
  expectedDay: () => string | undefined;
}

// 一键接线: 宿主绑定→控制器+调度器。控制器本体单例——不重复构造第二个控制器。
export function wireCollectScheduler(binding: CollectHostBinding): WiredCollect {
  const done = binding.done ?? new Set<string>(); // H51E2 控制器与调度器共享已核集
  const controller = new H49CollectController({
    probe: binding.probe,
    now: binding.now,
    sleep: binding.sleep,
    waitPollMs: binding.waitPollMs,
    waitTimeoutMs: binding.waitTimeoutMs,
    minRecoveryProbes: binding.minRecoveryProbes,
    minStableMs: binding.minStableMs,
    probeMaxAgeMs: binding.probeMaxAgeMs,
    asOf: binding.asOf,
    done,
    frozenRoutes: binding.frozenRoutes,
    lockFile: binding.lockFile,
  });
  const expectedDay = () => (binding.asOf ? prevBusinessDay(binding.asOf()) : undefined);
  const scheduler = new H49CollectScheduler({
    controller,
    makeJob: binding.makeJob,
    persistOutcome: binding.persistOutcome,
    expectedDay,
    isDone: (k) => done.has(k),
    now: binding.now,
    freeDiskGib: binding.freeDiskGib,
    availableGib: binding.availableGib,
  });
  return { controller, scheduler, expectedDay };
}
