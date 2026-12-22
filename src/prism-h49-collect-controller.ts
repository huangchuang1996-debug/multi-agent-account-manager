// H49 8GB 串行单采控制器——本地隔离排队,不调真实采集、不降原保护阈值。
// 语义对齐五店机 browser_resource_guard: available≥1536MB 且 commitHeadroom≥3072MB
// 才放行;不足→排队退让、定时重检、回升后按业务键幂等恢复。
// 串行由 promise 链保证(原子): 任意并发 submit 都进入同一管道,天然 maxActive=1。
// 跨进程单执行: 可选 lockFile(原子独占创建)防多实例并行。
// rc≠0 语义: 仅 runner 显式 notExecuted:true(已证实未执行的只读失败)→resource_failed
// 不记键可重试;rc4 及其他非零=未知(不完整≠未执行)→needs_recheck 留待回查,不盲重。
// 1328E 五店采集恢复: recollect 按实体+渠道串行补采计划——查原件命中即采信不重跑,
// 内存恢复须连续 minRecoveryProbes 次探针达标才放行(回升复核防抖动误放),
// 超时后再查原件、rc0 复核原件缺席=静默失败不记 done;已核 done 与冻结路由
// 结构上不重跑,单项结果退让不中断批次。
// 1341E 业务日核对: 主线实测 period_mismatch——模块 captured≠日期正确。采信原件须
// businessDay==期望日(job.businessDay 优先,缺省 as_of-1);原件缺日期不走已完成,
// 日期不符=period_mismatch、直播窗误作日报=live_as_daily 一律进隔离集(source_isolated,
// 不自动重跑,须显式 releaseIsolated)。同一业务日同渠道按 businessKey 分开重试。
// 1400E 早班恢复: 物理可用达标但提交余量(commitHeadroom)不足→BROWSER_MEMORY_HELD
// 确证未执行;分页文件生效后由 recoverSlotJobs 恢复入口按 slot 持久态投影串行补采——
// 仅 确证未执行+无在途+未冻结+未隔离+同营业日缺项 者放行,强制先回查原件,实体+平台+模块+
// 业务日四元防重;探针陈旧/缺失/非有限一律不放行;不调用整批评价及任何同步。
// 1523E 波动水位调度: 物理内存 532~2681MB 抖动曾致任务被跳过。step() 为对接原机的
// 单步入口——每调用一次仅探测一次(无忙等),连续稳定(≥minRecoveryProbes 探且可选
// minStableMs)才放行一项并清零重攒,短回升不误放;未达标返回 awaiting_stable 不占锁
// 不占资源,本控制器不持有、不释放商家配置与在途任务资源。保护线 1536/3072 不变。
// 1532E 反例修复: 同 tick 并发双提(同步门检查早于 inflight 置位)曾致前项未知失败后
// 后排同键项仍重跑。现 排到(exec 顶) 与 持锁后 双重复核 已完成/待核/隔离/冻结 四态,
// 命中即退让;run 抛异常同样进待核集。真实宿主应明确: minRecoveryProbes≥2 多探针、
// minStableMs 稳定时长、lockFile 原任务互斥——单探针+零时长仅为测试压缩形态。

// 1341E 查原件探测结果: 结构化形态携原件 businessDay/窗口类型;兼容旧字符串三态(无日期信息)。
export type OriginalProbeResult =
  | "present" | "missing" | "unknown"
  | { state: "present" | "missing" | "unknown"; businessDay?: string; windowKind?: string };

export interface CollectJob {
  businessKey: string; // 幂等键——恢复时按它去重
  storeId: string;
  channel: string;
  businessDay?: string; // 1341E 期望业务日(YYYY-MM-DD)——缺省用 as_of-1 期望值
  run: () => Promise<{ rc: number; output?: string; notExecuted?: boolean }>;
  // 1328E/1341E 查原件: 核对 source_result 原件是否已产出及业务日/窗口(补采前/超时后/rc0 后复核)。
  // 注入真实查找(存储/队列);可选——缺省不查,语义与旧版一致。
  checkOriginal?: () => Promise<OriginalProbeResult>;
}

export interface MemSnapshot {
  availableMb: number;
  commitHeadroomMb: number;
  capturedAtMs?: number; // 1400E 探针采集时刻(ms)——配 probeMaxAgeMs 时必检新鲜度
}

export type CollectOutcome =
  | { businessKey: string; status: "collected"; rc: number; output?: string }
  | { businessKey: string; status: "duplicate" }
  // notExecuted:true=确证未执行(run 未启动)——主线可持久化为 BROWSER_MEMORY_HELD 供恢复投影。
  | { businessKey: string; status: "resource_wait_timeout"; waitedMs: number; notExecuted?: true }
  | { businessKey: string; status: "resource_failed"; rc: number; output?: string }
  | { businessKey: string; status: "needs_recheck"; rc: number; output?: string }
  | { businessKey: string; status: "capacity_busy" }
  // 1328E: 冻结路由退让——撤权/故障的实体+渠道登记后不重跑,解冻须显式 unfreezeRoute。
  | { businessKey: string; status: "route_frozen" }
  // 1328E: 查原件命中——source_result 已产出即采信记 done,不重跑(output 携原件证据可选)。
  | { businessKey: string; status: "recovered_original"; output?: string }
  // 1328E: rc0 但原件缺席=静默失败——不记 done 进回查集,不把未产出当已采。
  | { businessKey: string; status: "source_missing"; rc: number; output?: string }
  // 1341E: 原件隔离——日期不符(period_mismatch)/直播窗误作日报(live_as_daily)。
  // 隔离件不采信不重跑,须显式 releaseIsolated 后才可再进入计划。
  | { businessKey: string; status: "source_isolated"; reason: string; output?: string }
  // 1400E: slot 恢复投影不符放行条件(非确证未执行/在途/跨日/四元重复/无 runner)——如实记账不采。
  | { businessKey: string; status: "slot_skipped"; reason: string }
  // 1523E: step 单步未达连续稳定——probes=当前连达标数;不占锁不占资源,下 tick 续探。
  | { businessKey: string; status: "awaiting_stable"; probes: number };

export interface CollectLockIo {
  openSync(path: string, flags: string): number;
  writeSync(fd: number, s: string): void;
  closeSync(fd: number): void;
  unlinkSync(path: string): void;
  mkdirSync(path: string, o: { recursive: boolean }): void;
  dirname(path: string): string;
}

// F03 浏览器容量硬门：1536MiB 物理可用 + 3072MiB 提交余量是最低下限；
// 单路容量等待最多 300 秒。阈值只能上调收紧，不能由配置下调放宽。
export const BROWSER_MIN_AVAILABLE_MB = 1536;
export const BROWSER_MIN_COMMIT_HEADROOM_MB = 3072;
export const BROWSER_MAX_WAIT_MS = 300_000;

function assertBrowserCapacityConfig(deps: CollectControllerDeps): void {
  if (deps.minAvailableMb !== undefined
    && (!Number.isFinite(deps.minAvailableMb) || deps.minAvailableMb < BROWSER_MIN_AVAILABLE_MB)) {
    throw new Error(`minAvailableMb_below_browser_floor:${BROWSER_MIN_AVAILABLE_MB}`);
  }
  if (deps.minCommitHeadroomMb !== undefined
    && (!Number.isFinite(deps.minCommitHeadroomMb) || deps.minCommitHeadroomMb < BROWSER_MIN_COMMIT_HEADROOM_MB)) {
    throw new Error(`minCommitHeadroomMb_below_browser_floor:${BROWSER_MIN_COMMIT_HEADROOM_MB}`);
  }
  if (deps.waitTimeoutMs !== undefined
    && (!Number.isFinite(deps.waitTimeoutMs) || deps.waitTimeoutMs <= 0 || deps.waitTimeoutMs > BROWSER_MAX_WAIT_MS)) {
    throw new Error(`waitTimeoutMs_exceeds_browser_wait_cap:${BROWSER_MAX_WAIT_MS}`);
  }
}

export interface CollectControllerDeps {
  probe: () => MemSnapshot;                       // 内存探测(注入——可换真实 GlobalMemoryStatusEx)
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  minAvailableMb?: number;                        // 默认 1536(原保护阈值——不降低)
  minCommitHeadroomMb?: number;                   // 默认 3072
  waitPollMs?: number;                            // 退让重检间隔(默认 3000)
  waitTimeoutMs?: number;                         // 重检超时上限(默认 120_000)
  minRecoveryProbes?: number;                     // 1328E 内存恢复复核: 连续 N 次探针达标才放行(默认 1=单次)
  frozenRoutes?: Set<string>;                     // 1328E 冻结路由键集 collectRouteKey(storeId,channel)——共享可变注册表
  asOf?: () => string;                            // 1341E 报告基准日(YYYY-MM-DD)——期望业务日=减一;job.businessDay 可逐件覆盖
  probeMaxAgeMs?: number;                         // 1400E 探针新鲜度上限——配后 capturedAtMs 缺失/超龄一律不放行
  minStableMs?: number;                           // 1523E 连续稳定最短时长(step 路径,默认 0=只看探针数)——短回升不放行
  lockFile?: string;                              // 跨进程互斥锁文件(可选)
  lockIo?: CollectLockIo;                         // 锁 I/O 注入(默认 node fs)
  done?: Set<string>;                             // 已处理业务键(恢复幂等)
}

// 冻结路由键: 实体+渠道两级定位——撤权/故障通道登记后整路不重跑。
export function collectRouteKey(storeId: string, channel: string): string {
  return `${storeId}|${channel}`;
}

export interface RecollectReport {
  plan: string[];                                              // 串行执行序(实体→渠道→键)——可审计
  outcomes: CollectOutcome[];                                  // 与计划同序,逐项结果
  counts: Partial<Record<CollectOutcome["status"], number>>;   // 分状态台账
}

// 1328E 补采计划排序: 按实体(storeId)→渠道(channel)→业务键字典序——同店同渠道相邻串行,
// 批次内确定性顺序,恢复时同一路由的作业连续处理。
export function buildRecollectPlan(items: CollectJob[]): CollectJob[] {
  return [...items].sort((a, b) =>
    a.storeId === b.storeId
      ? a.channel === b.channel
        ? a.businessKey.localeCompare(b.businessKey)
        : a.channel.localeCompare(b.channel)
      : a.storeId.localeCompare(b.storeId),
  );
}

// 1341E: as_of 减一——期望业务日(UTC 日界,不依赖宿主时区)。非法输入→undefined(无可核期望)。
export function prevBusinessDay(asOf: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOf.trim());
  if (!m) return undefined;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - 86_400_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

// 1341E 非日报窗口: 直播/实时/周月报等窗型不得采信为日报原件——直播误作日报须隔离。
const NON_DAILY_WINDOWS = new Set([
  "live", "livestream", "realtime", "hourly", "weekly", "monthly",
  "直播", "实时", "周报", "月报",
]);

// 探测归一化: 兼容旧字符串三态(无日期信息→按缺日期从严处理,不走已完成)。
interface NormalizedProbe {
  state: "present" | "missing" | "unknown";
  businessDay?: string;
  windowKind?: string;
}
function normalizeProbe(raw: OriginalProbeResult): NormalizedProbe {
  if (raw === "present" || raw === "missing" || raw === "unknown") return { state: raw };
  if (raw && typeof raw === "object") {
    const state = raw.state;
    if (state === "present" || state === "missing" || state === "unknown") {
      return {
        state,
        businessDay: typeof raw.businessDay === "string" ? raw.businessDay : undefined,
        windowKind: typeof raw.windowKind === "string" ? raw.windowKind : undefined,
      };
    }
  }
  return { state: "unknown" }; // 异形返回=查不清
}

// 原件采信判定: adopt=日期相符采信;absent/unknown=未产出/查不清;hold_date=缺日期或
// 无期望可核(不走已完成);isolate_period/isolate_window=日期不符/非日报窗(隔离)。
type OriginalJudgment = "adopt" | "absent" | "unknown" | "hold_date" | "isolate_period" | "isolate_window";

// 1400E slot 恢复投影: 主线持久层(原始 slot 台账)各 job 状态——
// 仅 lastStatus==="BROWSER_MEMORY_HELD" 且 notExecuted===true(确证未执行)可补采。
export interface SlotJobState {
  businessKey: string;
  storeId: string;
  channel: string;          // 平台
  module?: string;          // 模块
  businessDay?: string;     // 营业日(YYYY-MM-DD)
  lastStatus: string;       // 持久态——BROWSER_MEMORY_HELD=内存挂起未执行
  notExecuted?: boolean;    // 持久层确证未执行证据
}

// 实体+平台+模块+业务日四元防重键——同一组合在投影中只算一份缺项。
export function collectSlotKey(s: { storeId: string; channel: string; module?: string; businessDay?: string }): string {
  return `${s.storeId}|${s.channel}|${s.module ?? "-"}|${s.businessDay ?? "-"}`;
}

// 恢复件工厂: 为合格 slot 补 live 执行体——返回 undefined/无 run 者按 no_runner_wired 记账跳过。
export type SlotJobFactory = (s: SlotJobState) =>
  { run: CollectJob["run"]; checkOriginal?: CollectJob["checkOriginal"] } | undefined;

// 1116M: 不按 rc 码推断未执行——rc4(collection_incomplete)可能已部分执行,须显式 notExecuted 证据。

export class H49CollectController {
  private deps: Required<Omit<CollectControllerDeps, "done" | "lockFile" | "lockIo" | "frozenRoutes" | "asOf" | "probeMaxAgeMs" | "minStableMs">> & {
    done: Set<string>; lockFile?: string; lockIo?: CollectLockIo; frozenRoutes: Set<string>;
    asOf?: () => string; probeMaxAgeMs?: number; minStableMs?: number;
  };
  private queue: Promise<unknown> = Promise.resolve(); // 串行管道——原子互斥
  private inflight = new Set<string>();
  private recheckRequired = new Set<string>();
  private isolated = new Set<string>(); // 1341E 隔离集——窗口/日期不符件,须 releaseIsolated 解除
  // 1523E 稳定状态机(step 专用): 连达标探针数+首达标时刻——放行一项即清零,短回升不连放。
  private stableStreak = 0;
  private stableSinceMs: number | undefined;

  constructor(deps: CollectControllerDeps) {
    assertBrowserCapacityConfig(deps);
    this.deps = {
      probe: deps.probe,
      now: deps.now ?? (() => Date.now()),
      sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
      minAvailableMb: deps.minAvailableMb ?? BROWSER_MIN_AVAILABLE_MB,
      minCommitHeadroomMb: deps.minCommitHeadroomMb ?? BROWSER_MIN_COMMIT_HEADROOM_MB,
      waitPollMs: deps.waitPollMs ?? 3_000,
      waitTimeoutMs: deps.waitTimeoutMs ?? 120_000,
      minRecoveryProbes: deps.minRecoveryProbes ?? 1,
      frozenRoutes: deps.frozenRoutes ?? new Set<string>(),
      asOf: deps.asOf,
      probeMaxAgeMs: deps.probeMaxAgeMs,
      minStableMs: deps.minStableMs,
      lockFile: deps.lockFile,
      lockIo: deps.lockIo,
      done: deps.done ?? new Set<string>(),
    };
  }

  // 1400E 探针拒坏: 抛错/缺失/非有限一律不放行;配 probeMaxAgeMs 后 capturedAtMs 缺失或超龄=陈旧不放行。
  private canStart(): boolean {
    let m: MemSnapshot;
    try {
      m = this.deps.probe();
    } catch {
      return false;
    }
    if (!m || !Number.isFinite(m.availableMb) || !Number.isFinite(m.commitHeadroomMb)) return false;
    if (this.deps.probeMaxAgeMs !== undefined) {
      const cap = m.capturedAtMs;
      if (typeof cap !== "number" || !Number.isFinite(cap)) return false;
      if (this.deps.now() - cap > this.deps.probeMaxAgeMs) return false;
    }
    return m.availableMb >= this.deps.minAvailableMb && m.commitHeadroomMb >= this.deps.minCommitHeadroomMb;
  }

  // 排队退让+恢复复核: 不达阈值等待;1328E 回升需连续 minRecoveryProbes 次达标才放行
  // (单探达标可能是抖动——恢复复核防误放);超时返回 false。
  private async waitForCapacity(): Promise<{ ok: boolean; waitedMs: number }> {
    const start = this.deps.now();
    let streak = 0;
    for (;;) {
      streak = this.canStart() ? streak + 1 : 0;
      if (streak >= this.deps.minRecoveryProbes) {
        return { ok: true, waitedMs: this.deps.now() - start };
      }
      if (this.deps.now() - start >= this.deps.waitTimeoutMs) {
        return { ok: false, waitedMs: this.deps.now() - start };
      }
      await this.deps.sleep(this.deps.waitPollMs);
    }
  }

  // 冻结路由: 撤权/故障通道登记后 submit/recollect 一律退让不跑——解冻须显式 unfreezeRoute。
  freezeRoute(storeId: string, channel: string): void {
    this.deps.frozenRoutes.add(collectRouteKey(storeId, channel));
  }

  unfreezeRoute(storeId: string, channel: string): void {
    this.deps.frozenRoutes.delete(collectRouteKey(storeId, channel));
  }

  isRouteFrozen(storeId: string, channel: string): boolean {
    return this.deps.frozenRoutes.has(collectRouteKey(storeId, channel));
  }

  // 查原件安全壳: 钩子缺失或抛错一律 unknown——查不清不当已产出,也不让单项异常中断批次。
  private async probeOriginal(job: CollectJob): Promise<NormalizedProbe> {
    if (!job.checkOriginal) return { state: "unknown" };
    try {
      return normalizeProbe(await job.checkOriginal());
    } catch {
      return { state: "unknown" };
    }
  }

  // 1341E 期望业务日: job.businessDay 逐件优先,缺省 as_of-1。
  private expectedBusinessDay(job: CollectJob): string | undefined {
    return job.businessDay ?? (this.deps.asOf ? prevBusinessDay(this.deps.asOf()) : undefined);
  }

  // 1341E 原件采信判定(见 OriginalJudgment 注释): 日期与窗口双符才采信;
  // 原件缺日期/无期望可核=hold_date 不走已完成;不符与直播窗=隔离不盲重。
  private judgeOriginal(p: NormalizedProbe, job: CollectJob): OriginalJudgment {
    if (p.state !== "present") return p.state === "missing" ? "absent" : "unknown";
    if (p.windowKind && NON_DAILY_WINDOWS.has(p.windowKind.toLowerCase())) return "isolate_window";
    const expected = this.expectedBusinessDay(job);
    if (!p.businessDay || !expected) return "hold_date"; // 缺日期/缺期望=未证实,不放行
    return p.businessDay === expected ? "adopt" : "isolate_period";
  }

  // 1341E 隔离件管理: 隔离=不采信不重跑的硬停——核查后由 releaseIsolated 显式解除。
  isIsolated(businessKey: string): boolean {
    return this.isolated.has(businessKey);
  }

  releaseIsolated(businessKey: string): void {
    this.isolated.delete(businessKey);
  }

  private async acquireLock(key: string): Promise<boolean> {
    const lf = this.deps.lockFile;
    if (!lf) return true; // 未配跨进程锁——进程内管道已互斥
    const io = this.deps.lockIo ?? defaultLockIo();
    const start = this.deps.now();
    for (;;) {
      try {
        io.mkdirSync(io.dirname(lf), { recursive: true });
        const fd = io.openSync(lf, "wx"); // 原子独占创建——EEXIST=他进程持锁
        const pid = (globalThis as { process?: { pid?: number } }).process?.pid ?? "unknown";
        io.writeSync(fd, `${pid} ${key} ${this.deps.now()}`);
        io.closeSync(fd);
        return true;
      } catch {
        if (this.deps.now() - start >= this.deps.waitTimeoutMs) return false;
        await this.deps.sleep(this.deps.waitPollMs);
      }
    }
  }

  private releaseLock(): void {
    const lf = this.deps.lockFile;
    if (!lf) return;
    try { (this.deps.lockIo ?? defaultLockIo()).unlinkSync(lf); } catch { /* 锁文件可能已清 */ }
  }

  // 同键合并: submit 前查 done+inflight——已处理/在执行直接 duplicate 不进管道。
  // 1116M: needs_recheck 键同样拦截——rc4/未知失败未回查不得直接重跑(可能已部分执行)。
  submit(job: CollectJob): Promise<CollectOutcome> {
    if (this.deps.done.has(job.businessKey) || this.inflight.has(job.businessKey)) {
      return Promise.resolve({ businessKey: job.businessKey, status: "duplicate" });
    }
    // 1328E: 冻结路由不得重跑——submit 入口即拦,不进管道。
    if (this.isRouteFrozen(job.storeId, job.channel)) {
      return Promise.resolve({ businessKey: job.businessKey, status: "route_frozen" });
    }
    // 1341E: 隔离件硬停——窗口/日期不符未解除前不重跑不采信。
    if (this.isolated.has(job.businessKey)) {
      return Promise.resolve({ businessKey: job.businessKey, status: "source_isolated", reason: "isolated" });
    }
    if (this.recheckRequired.has(job.businessKey)) {
      return Promise.resolve({ businessKey: job.businessKey, status: "needs_recheck", rc: -1, output: "awaiting recheck before retry" });
    }
    const run = this.queue.then(() => this.exec(job));
    this.queue = run.then(() => undefined, () => undefined); // 串行推进
    return run;
  }

  // 1523E 单步调度入口(对接原机逐 tick 调用): 每次调用仅探测一次、至多放行一项——
  // 无忙等/无内部重试循环,调用方按节拍喂水位。连续稳定(minRecoveryProbes 连达标探针,
  // 可选 minStableMs 时长)才放行,放行即清零重攒——短回升不连放;未达标如实 awaiting_stable,
  // 不占锁、不占资源,不触碰商家配置与他方在途任务。与 submit 共用同一串行管道与判定。
  step(job: CollectJob): Promise<CollectOutcome> {
    if (this.deps.done.has(job.businessKey) || this.inflight.has(job.businessKey)) {
      return Promise.resolve({ businessKey: job.businessKey, status: "duplicate" });
    }
    if (this.isRouteFrozen(job.storeId, job.channel)) {
      return Promise.resolve({ businessKey: job.businessKey, status: "route_frozen" });
    }
    if (this.isolated.has(job.businessKey)) {
      return Promise.resolve({ businessKey: job.businessKey, status: "source_isolated", reason: "isolated" });
    }
    if (this.recheckRequired.has(job.businessKey)) {
      return Promise.resolve({ businessKey: job.businessKey, status: "needs_recheck", rc: -1, output: "awaiting recheck before retry" });
    }
    const run = this.queue.then(() => this.execStep(job));
    this.queue = run.then(() => undefined, () => undefined); // 串行推进——与 submit/recollect 共管道
    return run;
  }

  // step 管道内: 稳定门先于取锁——未达标直接退让,不进锁不持资源。
  // 放行项=连续稳定达标后的首项;锁内二次探测防"等锁期间水位回落"的 TOCTOU。
  private async execStep(job: CollectJob): Promise<CollectOutcome> {
    // 1532E 排到复核先于探测——被拦项不消耗探针预算。
    const g0 = this.gateOutcome(job);
    if (g0) return g0;
    this.inflight.add(job.businessKey);
    try {
      const t = this.deps.now();
      if (!this.canStart()) {
        this.stableStreak = 0;
        this.stableSinceMs = undefined;
        return { businessKey: job.businessKey, status: "awaiting_stable", probes: 0 };
      }
      if (this.stableSinceMs === undefined) this.stableSinceMs = t;
      this.stableStreak++;
      if (this.stableStreak < this.deps.minRecoveryProbes || t - this.stableSinceMs < (this.deps.minStableMs ?? 0)) {
        return { businessKey: job.businessKey, status: "awaiting_stable", probes: this.stableStreak };
      }
      // 连续稳定达标→只放行本项;清零后下一 tick 起重新攒稳定,防短回升连放。
      this.stableStreak = 0;
      this.stableSinceMs = undefined;
      const locked = await this.acquireLock(job.businessKey);
      if (!locked) return { businessKey: job.businessKey, status: "capacity_busy" };
      try {
        if (!this.canStart()) {
          // 持锁复核: 水位在取锁间隙回落——释放锁按未稳定退让。
          this.stableStreak = 0;
          this.stableSinceMs = undefined;
          return { businessKey: job.businessKey, status: "awaiting_stable", probes: 0 };
        }
        // 1532E 持锁复核四态——取锁间隙前项可能已转待核/冻结/隔离/完成。
        const g1 = this.gateOutcome(job);
        if (g1) return g1;
        return await this.runAndJudge(job);
      } finally {
        this.releaseLock();
      }
    } finally {
      this.inflight.delete(job.businessKey);
    }
  }

  // 1532E 管道内闸门(排到/持锁双重复核): 同步门只在 submit/step 调用瞬间检查,
  // 同 tick 并发双提都能通过——前项在管道内变成 已完成/待核/隔离/冻结 后,后排到的同键项
  // 必须在 排到(exec 顶) 与 持锁后 再核四态,任一命中即退让不重跑。
  // 顺序与 submit 同步门一致: done→frozen→isolated→recheck。
  private gateOutcome(job: CollectJob): CollectOutcome | null {
    if (this.deps.done.has(job.businessKey)) {
      return { businessKey: job.businessKey, status: "duplicate" };
    }
    if (this.isRouteFrozen(job.storeId, job.channel)) {
      return { businessKey: job.businessKey, status: "route_frozen" };
    }
    if (this.isolated.has(job.businessKey)) {
      return { businessKey: job.businessKey, status: "source_isolated", reason: "isolated" };
    }
    if (this.recheckRequired.has(job.businessKey)) {
      return { businessKey: job.businessKey, status: "needs_recheck", rc: -1, output: "awaiting recheck before retry" };
    }
    return null;
  }

  private async exec(job: CollectJob): Promise<CollectOutcome> {
    // 1532E 排到复核: 并发 submit 时首查在 exec 运行前——前序同键 exec 可能已写
    // done/recheck/isolated,或外部登记了冻结;命中即退让不重跑。
    const g0 = this.gateOutcome(job);
    if (g0) return g0;
    this.inflight.add(job.businessKey);
    try {
      const locked = await this.acquireLock(job.businessKey);
      if (!locked) return { businessKey: job.businessKey, status: "capacity_busy" };
      try {
        const w = await this.waitForCapacity();
        if (!w.ok) {
          // 1328E/1341E 超时后查原件: 等待期原件可能已由他路产出——
          // 日期窗口双符才采信;不符隔离,缺日期 hold,缺席照旧超时。
          const j = this.judgeOriginal(await this.probeOriginal(job), job);
          if (j === "adopt") {
            this.deps.done.add(job.businessKey);
            this.recheckRequired.delete(job.businessKey);
            return { businessKey: job.businessKey, status: "recovered_original" };
          }
          if (j === "isolate_period" || j === "isolate_window") {
            this.isolated.add(job.businessKey);
            return { businessKey: job.businessKey, status: "source_isolated", reason: j === "isolate_period" ? "period_mismatch" : "live_as_daily" };
          }
          if (j === "hold_date") {
            this.recheckRequired.add(job.businessKey);
            return { businessKey: job.businessKey, status: "needs_recheck", rc: -1, output: "original_date_missing" };
          }
          // 1400E: run 未启动=确证未执行——notExecuted 供主线持久化为 BROWSER_MEMORY_HELD。
          return { businessKey: job.businessKey, status: "resource_wait_timeout", waitedMs: w.waitedMs, notExecuted: true };
        }
        // 1532E 持锁复核: 排队/等待期间可能转冻结/转隔离/进待核(done 为注入共享集亦可外部写)
        // ——四态任一命中退让,不启动 run。
        const g1 = this.gateOutcome(job);
        if (g1) return g1;
        return await this.runAndJudge(job); // 串行管道放行后统一判定——exec/execStep 共用
      } finally {
        this.releaseLock();
      }
    } finally {
      this.inflight.delete(job.businessKey);
    }
  }

  // 执行+判定公共段(submit 阻塞路径与 step 单步路径共用):
  // rc0 后复核原件——缺席=静默失败;日期/窗口不符=产出错件→隔离;缺日期=不走已完成;双符才记 done。
  // rc≠0: 显式 notExecuted→resource_failed 可重试;未知→needs_recheck 不盲重。
  private async runAndJudge(job: CollectJob): Promise<CollectOutcome> {
    let r: { rc: number; output?: string; notExecuted?: boolean };
    try {
      r = await job.run();
    } catch (e) {
      // 1532E 异常也保留待核: run 抛错=状态未知——进回查集如实记账,submit/step 不再向上抛出
      // (调用方拿到的永远是 outcome,不会静默丢失,也不会因未捕获异常绕过待核闸)。
      this.recheckRequired.add(job.businessKey);
      return { businessKey: job.businessKey, status: "needs_recheck", rc: -1, output: `run_error:${String(e)}` };
    }
    if (r.rc === 0) {
      const j = this.judgeOriginal(await this.probeOriginal(job), job);
      if (j === "absent") {
        this.recheckRequired.add(job.businessKey);
        return { businessKey: job.businessKey, status: "source_missing", rc: r.rc, output: r.output };
      }
      if (j === "isolate_period" || j === "isolate_window") {
        this.isolated.add(job.businessKey);
        return { businessKey: job.businessKey, status: "source_isolated", reason: j === "isolate_period" ? "period_mismatch" : "live_as_daily", output: r.output };
      }
      if (j === "hold_date") {
        this.recheckRequired.add(job.businessKey);
        return { businessKey: job.businessKey, status: "needs_recheck", rc: r.rc, output: "original_date_missing" };
      }
      this.deps.done.add(job.businessKey);
      return { businessKey: job.businessKey, status: "collected", rc: r.rc, output: r.output };
    }
    const notExecuted = r.notExecuted === true; // 仅显式证据——rc4 不自动推断未执行
    if (notExecuted) {
      // 已证实未执行的只读失败——不记键,恢复后可重试。
      return { businessKey: job.businessKey, status: "resource_failed", rc: r.rc, output: r.output };
    }
    // 未知失败——记回查集,不盲重。
    this.recheckRequired.add(job.businessKey);
    return { businessKey: job.businessKey, status: "needs_recheck", rc: r.rc, output: r.output };
  }

  // 资源回升后按业务键恢复: 同键幂等——已采/在执行=duplicate;needs_recheck 键
  // 先回查(markRechecked)才可重提,未知不盲重。
  markRechecked(businessKey: string): void {
    this.recheckRequired.delete(businessKey);
  }

  needsRecheck(businessKey: string): boolean {
    return this.recheckRequired.has(businessKey);
  }

  async resume(jobs: CollectJob[]): Promise<CollectOutcome[]> {
    const out: CollectOutcome[] = [];
    for (const j of jobs) {
      if (this.recheckRequired.has(j.businessKey)) {
        out.push({ businessKey: j.businessKey, status: "needs_recheck", rc: -1, output: "awaiting recheck before retry" });
        continue;
      }
      out.push(await this.submit(j));
    }
    return out;
  }

  // 1328E 五店采集恢复·串行补采计划: 按实体+渠道排序逐项接通——
  //   去重(批次内同键/已核 done)→冻结路由退让→查原件(present 采信记 done 不重跑;
  //   needs_recheck 件原件缺席=已证实未产出,回查成立转补采;查不清保持 hold 不盲重)
  //   →submit 走串行管道(内存恢复复核+超时再查原件+rc0 静默失败闸)。
  // 单项结果退让记账,任何单项失败/超时/冻结不中断批次。
  async recollect(items: CollectJob[]): Promise<RecollectReport> {
    const plan = buildRecollectPlan(items);
    const outcomes: CollectOutcome[] = [];
    const counts: Partial<Record<CollectOutcome["status"], number>> = {};
    const seen = new Set<string>();
    const tally = (o: CollectOutcome) => {
      counts[o.status] = (counts[o.status] ?? 0) + 1;
      outcomes.push(o);
    };
    for (const item of plan) {
      // 去重: 批次内同键第二次出现即 duplicate——不重复进管道。
      if (seen.has(item.businessKey)) {
        tally({ businessKey: item.businessKey, status: "duplicate" });
        continue;
      }
      seen.add(item.businessKey);
      // 已核结果不重跑
      if (this.deps.done.has(item.businessKey)) {
        tally({ businessKey: item.businessKey, status: "duplicate" });
        continue;
      }
      // 冻结路由不重跑
      if (this.isRouteFrozen(item.storeId, item.channel)) {
        tally({ businessKey: item.businessKey, status: "route_frozen" });
        continue;
      }
      // 1341E 隔离件不重跑——解除前整项退让。
      if (this.isolated.has(item.businessKey)) {
        tally({ businessKey: item.businessKey, status: "source_isolated", reason: "isolated" });
        continue;
      }
      // 补采前查原件+业务日核对: 双符采信;不符隔离;缺日期 hold 不走已完成;
      // needs_recheck 件原件缺席=回查成立(证实未产出)转补采;查不清保持 hold 不盲重。
      const j = this.judgeOriginal(await this.probeOriginal(item), item);
      if (j === "adopt") {
        this.deps.done.add(item.businessKey);
        this.recheckRequired.delete(item.businessKey);
        tally({ businessKey: item.businessKey, status: "recovered_original" });
        continue;
      }
      if (j === "isolate_period" || j === "isolate_window") {
        this.isolated.add(item.businessKey);
        tally({ businessKey: item.businessKey, status: "source_isolated", reason: j === "isolate_period" ? "period_mismatch" : "live_as_daily" });
        continue;
      }
      if (j === "hold_date") {
        this.recheckRequired.add(item.businessKey);
        tally({ businessKey: item.businessKey, status: "needs_recheck", rc: -1, output: "original_date_missing" });
        continue;
      }
      if (this.recheckRequired.has(item.businessKey)) {
        if (j === "absent") {
          this.markRechecked(item.businessKey);
        } else {
          tally({ businessKey: item.businessKey, status: "needs_recheck", rc: -1, output: "awaiting recheck before retry" });
          continue;
        }
      }
      try {
        tally(await this.submit(item)); // 单项退让: 各记其账不中断计划
      } catch (e) {
        // run/钩子抛错=状态未知——进回查集留待核查,不盲重也不丢账。
        this.recheckRequired.add(item.businessKey);
        tally({ businessKey: item.businessKey, status: "needs_recheck", rc: -1, output: `run_error:${String(e)}` });
      }
    }
    return { plan: plan.map((i) => i.businessKey), outcomes, counts };
  }

  // 1802E slot 资格公共门(recoverSlotJobs 与调度器 ingest 共用,不双份逻辑):
  // 逐项判定持久态投影是否准入补采——确证未执行(HELD+notExecuted)→无在途/已核→
  // 未冻结→未隔离→未回查→同营业日→四元防重;返回 null=准入,否则为如实记账的拒绝 outcome。
  // 副作用约定: 准入通过时调用方持有的 tuples 集被登记(四元占位,同批/同调度器内防重)。
  // H51E1 跨重启回查: lastStatus=NEEDS_RECHECK(未知结果,可能已部分执行)亦准入——
  // 但准入即播种 recheckRequired,强制 recollect/step 先回查原件: 缺席=证实未产出转补采,
  // 在证双符=采信,查不清=hold 不盲重。在途生产任务(RUNNING 等其余态)一律跳过不触碰。
  slotAdmission(s: SlotJobState, expectedDay: string | undefined, tuples: Set<string>): CollectOutcome | null {
    const isUnknown = s.lastStatus === "NEEDS_RECHECK";
    // 确证未执行门槛: HELD 须 notExecuted 证据;NEEDS_RECHECK 为未知结果回查准入;
    // 其余持久态(含成功/在途/部分结果)一律跳过。
    if (!isUnknown && (s.lastStatus !== "BROWSER_MEMORY_HELD" || s.notExecuted !== true)) {
      return { businessKey: s.businessKey, status: "slot_skipped", reason: `state:${s.lastStatus || "missing"}${s.notExecuted === true ? "" : "+no_notExecuted"}` };
    }
    // 无在途/已核
    if (this.deps.done.has(s.businessKey) || this.inflight.has(s.businessKey)) {
      return { businessKey: s.businessKey, status: "duplicate" };
    }
    // 未冻结/未隔离/未回查
    if (this.isRouteFrozen(s.storeId, s.channel)) {
      return { businessKey: s.businessKey, status: "route_frozen" };
    }
    if (this.isolated.has(s.businessKey)) {
      return { businessKey: s.businessKey, status: "source_isolated", reason: "isolated" };
    }
    // 未回查(仅 HELD 适用): NEEDS_RECHECK 投影本就待回查——不拒,准入后播种走强制先回查。
    if (!isUnknown && this.recheckRequired.has(s.businessKey)) {
      return { businessKey: s.businessKey, status: "needs_recheck", rc: -1, output: "awaiting recheck before retry" };
    }
    // 同营业日缺项: 基准日已配则 slot 日须=期望日(as_of-1)——跨日/缺日不进本批
    if (expectedDay !== undefined && s.businessDay !== expectedDay) {
      return { businessKey: s.businessKey, status: "slot_skipped", reason: s.businessDay ? `business_day_mismatch:${s.businessDay}` : "business_day_missing" };
    }
    // 实体+平台+模块+业务日四元防重——同组合只取第一份
    const tuple = collectSlotKey(s);
    if (tuples.has(tuple)) {
      return { businessKey: s.businessKey, status: "slot_skipped", reason: `same_slot_tuple:${tuple}` };
    }
    tuples.add(tuple);
    // H51E1: 未知结果准入即播种回查集——recollect 强制先查原件(step 路径则硬停待核),
    // 未播种直接放行的盲重通道不存在。
    if (isUnknown) this.recheckRequired.add(s.businessKey);
    return null;
  }

  // 1400E 早班恢复入口(供主线调用): 原始 slot 各 job 持久态投影→资格门逐项过滤——
  //   仅 确证未执行(lastStatus=BROWSER_MEMORY_HELD 且 notExecuted===true)+无在途(done/inflight)
  //   +未冻结+未隔离+未在回查+同营业日缺项(asOf 已配则 businessDay 须=期望日) 者,
  //   经实体+平台+模块+业务日四元防重后由 makeJob 补执行体,走 recollect 强制先回查串行补采。
  // 不符项一律 slot_skipped/duplicate/route_frozen/needs_recheck 记账,不盲重跑;
  // 本入口不调用整批评价及任何同步——只按投影逐项核对本地状态。
  async recoverSlotJobs(states: SlotJobState[], makeJob: SlotJobFactory): Promise<RecollectReport> {
    const eligible: CollectJob[] = [];
    const pre: CollectOutcome[] = [];
    const counts: Partial<Record<CollectOutcome["status"], number>> = {};
    const bump = (o: CollectOutcome) => { counts[o.status] = (counts[o.status] ?? 0) + 1; pre.push(o); };
    const tuples = new Set<string>();
    const expectedDay = this.deps.asOf ? prevBusinessDay(this.deps.asOf()) : undefined;
    for (const s of states) {
      // 1802E 资格判定走公共门 slotAdmission——与调度器 ingest 同一套,不双份逻辑。
      const deny = this.slotAdmission(s, expectedDay, tuples);
      if (deny) {
        bump(deny);
        continue;
      }
      const f = makeJob(s);
      if (!f || typeof f.run !== "function") {
        bump({ businessKey: s.businessKey, status: "slot_skipped", reason: "no_runner_wired" });
        continue;
      }
      eligible.push({
        businessKey: s.businessKey, storeId: s.storeId, channel: s.channel,
        businessDay: s.businessDay, run: f.run, checkOriginal: f.checkOriginal,
      });
    }
    const rep = await this.recollect(eligible); // 强制先回查(judgeOriginal)+串行管道在内部
    for (const [k, v] of Object.entries(rep.counts)) {
      counts[k as CollectOutcome["status"]] = (counts[k as CollectOutcome["status"]] ?? 0) + v;
    }
    return { plan: [...pre.map((o) => o.businessKey), ...rep.plan], outcomes: [...pre, ...rep.outcomes], counts };
  }
}

function defaultLockIo(): CollectLockIo {
  const p = (globalThis as { process?: { getBuiltinModule?(n: string): unknown; pid?: number } }).process;
  if (!p?.getBuiltinModule) throw new Error("cross-process lock requires node host");
  const fs = p.getBuiltinModule("node:fs") as {
    openSync(path: string, flags: string): number; writeSync(fd: number, s: string): void;
    closeSync(fd: number): void; unlinkSync(path: string): void;
    mkdirSync(path: string, o: { recursive: boolean }): void;
  };
  const path = p.getBuiltinModule("node:path") as { dirname(p: string): string };
  return {
    openSync: (fp, fl) => fs.openSync(fp, fl),
    writeSync: (fd, s) => fs.writeSync(fd, s),
    closeSync: (fd) => fs.closeSync(fd),
    unlinkSync: (fp) => fs.unlinkSync(fp),
    mkdirSync: (fp, o) => fs.mkdirSync(fp, o),
    dirname: (fp) => path.dirname(fp),
  };
}
