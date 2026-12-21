// H49-G 1523G/1531G 原批次选店超时后的逐店续核恢复清单——消费层,不重复审核。
// 输入是 verifyReviewBatch 的既有核验结果 + 宿主逐店执行回报(只读、脱敏),
// 输出按 原店|平台|批次 归并、键级保留 版本 的恢复清单:
//   跳过已展示 / 未知只回查 / 异常中止本店、其他店继续 / 任何键都不授予重发。
//
// 绑定铁律(1531G 反例修复): 回报必须绑定 业务日(+运行批次)才能证明某组的事实——
//   12/19 早班的 proven selection_timeout 绝不能裁到 12/18 的组上;
//   缺 batchDay/runId 证据的回报一律 unbound,所在组只按无回报待核,不得继承。
// 商户选择超时的"续跑"仅限只读核验证环节(回查展示/补诊断),不得跨日跨班,
// 未知投递永不自动重发。真实症状约束: 早晚班均 3300s 超时,
// 仅早班确诊"选店日期 15s 超时";晚班同因未确诊时不得强认。
//
// 主线接入(主线独占,本模块不写原机脚本):
//   const out = verifyReviewBatch({replies, readback, now});
//   const plan = planStoreRecovery(out, hostStoreRunReports);
//   // plan.groups → 运营逐店续核清单;plan.unboundReports → 绑定不上的回报(缺证据);
//   // plan.totals → 汇总;resendAllowed 恒 false。
// 红线: 不读正文、不发评价、不重发、不触设备/网络/账号。

import type { ReviewBatchRow, ReviewBatchVerifyResult } from "./prism-review-batch-verify";

// 宿主逐店执行回报(只读投影,字段由宿主脱敏后提供)。
// 同一店/平台可有多班回报(早班/晚班),取 atMs 最新的一条为当前事实。
export type StoreRunOutcome =
  | "completed"           // 本店正常跑完
  | "selection_timeout"   // 选店阶段超时(诊断见 diagnosis.proven)
  | "aborted"             // 异常中止
  | "unknown";            // 本店结果未知——只回查

export interface StoreRunDiagnosis {
  cause: string;          // 诊断结论令牌,如 "selection_date_15s_timeout"
  proven: boolean;        // 是否确诊——未确诊不得跨班/跨店强认
  timeoutMs?: number;     // 实测超时时长(虚构/实测值,仅展示)
}

export interface StoreRunReport {
  storeId: string;
  platform: string;
  shift?: string;         // 班次标签(早班/晚班),仅追溯用
  batchDay?: string;      // 业务日绑定——缺失则回报不可用于任何组(unbound)
  runId?: string;         // 运行批次号——给出时须命中该组任一 jobId 才算绑定
  outcome: StoreRunOutcome;
  diagnosis?: StoreRunDiagnosis;
  atMs?: number;          // 回报时刻;同日多条取最新
}

export type RecoveryKeyAction =
  | "skip"     // 已展示/未进发送流程——跳过
  | "recheck"  // 未知/已发未证——只回查,绝不重发
  | "hold"     // 应发未发等——挂起待审批,本模块不授权
  | "abort";   // 证据冲突——中止本键(并升级为中止本店)

export type StoreRecoveryAction =
  | "sweep"    // 正常完结店:仅核销清扫(展示跳过、未知回查)
  | "resume"   // 选店超时已确诊:续核本店剩余键
  | "hold"     // 超时未确诊/本店结果未知:先补诊断,不续跑不强认
  | "abort";   // 异常:中止本店,其他店继续

export interface RecoveryKeyItem {
  key: string;
  storeId: string;
  platform: string;
  reviewId: string;
  replyVersion: string;
  batchDay?: string;
  category: string;
  action: RecoveryKeyAction;
  reason: string;
  crossDay: boolean;
  overdue: boolean;
  resendAllowed: false;   // 恒 false——恢复清单永不授予重发
}

export interface StoreRecoveryGroup {
  storeId: string;
  platform: string;
  batchDay: string;       // "unbatched" = 无批次业务日依据的键
  shift?: string;
  replyVersions: string[];
  action: StoreRecoveryAction;
  reason: string;
  resumeScope?: "read_only_verification"; // action=resume 时恒为此——续跑仅限只读核验证环节
  selection?: { outcome: StoreRunOutcome; cause?: string; proven?: boolean; timeoutMs?: number };
  keys: RecoveryKeyItem[];
  resendAllowed: false;
}

export interface UnboundStoreReport {
  storeId: string;
  platform: string;
  batchDay?: string;
  shift?: string;
  runId?: string;
  outcome: StoreRunOutcome;
  reason:
    | "missing_batch_day"    // 回报无业务日——不得用于任何组
    | "store_has_no_rows"    // 该店/平台在本批次核验中无行
    | "batch_day_mismatch"   // 业务日对不上任何组——不得跨日继承
    | "run_id_mismatch";     // 运行批次号不命中该组 jobIds
}

export interface StoreRecoveryPlan {
  batchDay: string;
  generatedAtMs: number;
  groups: StoreRecoveryGroup[];
  unboundReports: UnboundStoreReport[]; // 绑定不上的回报——缺证据仅待核,不继承
  totals: {
    stores: number;
    keysTotal: number;
    keysSkip: number;
    keysRecheck: number;
    keysHold: number;
    keysAbort: number;
    storesResume: number;
    storesHold: number;
    storesAbort: number;
    storesSweep: number;
  };
  resendAllowed: false;   // 计划级恒 false
}

// 键级处置——只看核验行类别,不重新审计。
function keyDisposition(r: ReviewBatchRow): { action: RecoveryKeyAction; reason: string } {
  if (r.stage === "displayed") return { action: "skip", reason: "already_displayed" };
  if (r.category === "conflict") return { action: "abort", reason: "evidence_conflict" };
  if (r.category === "unknown") return { action: "recheck", reason: "unknown_recheck_only" };
  if (r.category === "sent_unproven") return { action: "recheck", reason: "display_unproven_recheck" };
  if (r.category === "expected_unsent") return { action: "hold", reason: "await_approval_no_resend" };
  return { action: "skip", reason: "not_in_send_flow" };
}

// 店级动作裁决: 异常(冲突键/aborted) > 未知 > 超时(确诊续跑/未确诊挂起) > 清扫。
function storeAction(
  report: StoreRunReport | undefined,
  hasConflict: boolean,
): { action: StoreRecoveryAction; reason: string } {
  if (hasConflict) return { action: "abort", reason: "evidence_conflict_in_store" };
  if (!report) return { action: "sweep", reason: "no_run_report_verify_only" };
  switch (report.outcome) {
    case "aborted": return { action: "abort", reason: `store_aborted:${report.diagnosis?.cause ?? "undiagnosed"}` };
    case "unknown": return { action: "hold", reason: "store_outcome_unknown_recheck_first" };
    case "selection_timeout":
      return report.diagnosis?.proven === true
        ? { action: "resume", reason: `selection_timeout_proven:${report.diagnosis.cause}` }
        : { action: "hold", reason: "selection_timeout_cause_unproven_no_inherit" };
    case "completed":
    default: return { action: "sweep", reason: "completed_verify_only" };
  }
}

export function planStoreRecovery(
  verify: ReviewBatchVerifyResult,
  stores?: readonly StoreRunReport[],
  opts?: { now?: number },
): StoreRecoveryPlan {
  const now = opts?.now ?? Date.now();

  // 1. 回报按 店|平台 聚簇(全部保留)——绑定在组级按业务日+运行批次裁决
  const byStore = new Map<string, StoreRunReport[]>();
  for (const s of stores ?? []) {
    const k = `${s.storeId}|${s.platform}`;
    const arr = byStore.get(k) ?? [];
    arr.push(s);
    byStore.set(k, arr);
  }

  // 2. 行 → 店|平台|批次业务日 分组(键级保留 replyVersion)
  const groups = new Map<string, ReviewBatchRow[]>();
  for (const r of verify.rows) {
    const gk = `${r.storeId}|${r.platform}|${r.batchDay ?? "unbatched"}`;
    const arr = groups.get(gk) ?? [];
    arr.push(r);
    groups.set(gk, arr);
  }

  // 3. 组级绑定: 仅当 回报.batchDay === 组业务日 且 (runId 缺省或命中组 jobIds) 才算证据;
  //    同日多条取 atMs 最新。绑定不上的回报全部进 unboundReports——缺证据仅待核,不继承。
  const consumed = new Set<StoreRunReport>();
  const out: StoreRecoveryGroup[] = [...groups.entries()].map(([gk, rows]) => {
    const [storeId, platform, batchDay] = gk.split("|");
    const groupJobIds = new Set(rows.flatMap((r) => r.jobIds ?? []));
    const candidates = byStore.get(`${storeId}|${platform}`) ?? [];
    const bound = candidates
      .filter((r) => batchDay !== "unbatched" && r.batchDay === batchDay)
      .filter((r) => !r.runId || groupJobIds.has(r.runId))
      .sort((a, b) => (b.atMs ?? 0) - (a.atMs ?? 0));
    const report = bound[0];
    for (const b of bound) consumed.add(b); // 同日多班均被新回报取代——已消费,不算 unbound

    const hasConflict = rows.some((r) => r.category === "conflict");
    const { action, reason } = storeAction(report, hasConflict);
    const keys: RecoveryKeyItem[] = rows.map((r) => {
      const d = keyDisposition(r);
      return {
        key: r.key, storeId: r.storeId, platform: r.platform,
        reviewId: r.reviewId, replyVersion: r.replyVersion, batchDay: r.batchDay,
        category: r.category, action: d.action, reason: d.reason,
        crossDay: r.crossDay, overdue: r.overdue, resendAllowed: false,
      };
    });
    return {
      storeId, platform, batchDay,
      shift: report?.shift,
      replyVersions: [...new Set(rows.map((r) => r.replyVersion))].sort(),
      action, reason,
      resumeScope: action === "resume" ? "read_only_verification" as const : undefined,
      selection: report && {
        outcome: report.outcome,
        cause: report.diagnosis?.cause,
        proven: report.diagnosis?.proven,
        timeoutMs: report.diagnosis?.timeoutMs,
      },
      keys,
      resendAllowed: false,
    };
  });
  out.sort((a, b) => `${a.storeId}|${a.platform}|${a.batchDay}`.localeCompare(`${b.storeId}|${b.platform}|${b.batchDay}`));

  // 4. 未绑定回报归档: 每条给出不可继承的原因
  const groupDaysByStore = new Map<string, Set<string>>();
  for (const gk of groups.keys()) {
    const [storeId, platform, batchDay] = gk.split("|");
    const sk = `${storeId}|${platform}`;
    const s = groupDaysByStore.get(sk) ?? new Set<string>();
    s.add(batchDay);
    groupDaysByStore.set(sk, s);
  }
  const unboundReports: UnboundStoreReport[] = [];
  for (const s of stores ?? []) {
    if (consumed.has(s)) continue;
    const sk = `${s.storeId}|${s.platform}`;
    let reason: UnboundStoreReport["reason"];
    if (!s.batchDay) reason = "missing_batch_day";
    else if (!groupDaysByStore.has(sk)) reason = "store_has_no_rows";
    else if (!groupDaysByStore.get(sk)!.has(s.batchDay)) reason = "batch_day_mismatch";
    else reason = "run_id_mismatch";
    unboundReports.push({
      storeId: s.storeId, platform: s.platform, batchDay: s.batchDay,
      shift: s.shift, runId: s.runId, outcome: s.outcome, reason,
    });
  }

  const totals = {
    stores: out.length,
    keysTotal: out.reduce((n, g) => n + g.keys.length, 0),
    keysSkip: out.reduce((n, g) => n + g.keys.filter((k) => k.action === "skip").length, 0),
    keysRecheck: out.reduce((n, g) => n + g.keys.filter((k) => k.action === "recheck").length, 0),
    keysHold: out.reduce((n, g) => n + g.keys.filter((k) => k.action === "hold").length, 0),
    keysAbort: out.reduce((n, g) => n + g.keys.filter((k) => k.action === "abort").length, 0),
    storesResume: out.filter((g) => g.action === "resume").length,
    storesHold: out.filter((g) => g.action === "hold").length,
    storesAbort: out.filter((g) => g.action === "abort").length,
    storesSweep: out.filter((g) => g.action === "sweep").length,
  };

  return { batchDay: verify.batchDay, generatedAtMs: now, groups: out, unboundReports, totals, resendAllowed: false };
}
