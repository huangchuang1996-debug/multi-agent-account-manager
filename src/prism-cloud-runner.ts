// Executes one 02 cloud route through a driver, consulting the deterministic
// guards before every action. The driver is the only thing that touches a
// page; production transport to a real cloud computer is not part of this file.
import {
  acquireEnvironmentLease, evaluateMerchantPicker, invalidateEnvironmentLease, locateEnvironmentWindow,
  nextCloudAction, pageTextAsData, planVisibleControlAction, releaseEnvironmentLease, sameMerchant,
  validateBusinessEvidence, validateMerchantConfirmation,
  type CloudEnvironment, type CloudLease, type CloudWindowObservation, type EvidenceScope, type MerchantCandidate,
} from "./prism-cloud-guard";

type Dialog = NonNullable<Parameters<typeof nextCloudAction>[0]["systemDialog"]>;
export type CloudObservation = {
  at: number;
  userActive?: boolean;
  loading?: boolean;
  windows: CloudWindowObservation[];
  focusedAlias?: string;
  systemDialog?: Dialog;
  picker?: {
    listVisible: boolean; loginRequired?: boolean; candidates: MerchantCandidate[]; selectedIndex?: number; hoverOnly?: boolean;
    container: {scrollTop: number; clientHeight: number; scrollHeight: number};
    confirm?: {top: number; bottom: number; inSameCard: boolean; visible: boolean};
  };
  report?: {merchant: string; rangeStart: string; rangeEnd: string; metrics: {people: number | null; newSaves: number | null; newReviews: number | null}; evidenceRef: string};
  navigated?: boolean;
};
export type CloudAction =
  | {type: "click"; target: "cancel" | "free_experience" | "skip_free_intro" | "merchant" | "confirm"; index?: number}
  | {type: "key"; key: "space"; target: "cancel"}
  | {type: "scroll"; target: "container"; delta: number};
export interface CloudDriver {
  observe(): CloudObservation | Promise<CloudObservation>;
  act(action: CloudAction): void | Promise<void>;
}
export type CloudRouteTask = {
  id: string; requestId: string; seat: "02"; organization: string; project: string;
  store: string; merchant: string; platform: string; businessDay: string; accountAlias: string;
};
export type VerifiedPeopleRow = {
  store: string; platform: string; day: string; captured: string; source: string;
  people: number | null; newSaves: number | null; newReviews: number | null;
  identity: "verified"; environment: string; persistentId: string; merchant: string; evidenceRef: string; requestId: string;
};
export type TraceStep = {at: number; seen: string; decision: {type: string; target?: string; reason: string}};
export type CloudGap = "原生弹窗" | "升级遮挡" | "需要授权" | "费用提示" | "登录失效" | "分店待核" | "日期待核" | "报表不可达" | "身份冻结";
export type CloudRouteResult = {
  status: "verified" | "stopped" | "suspended" | "rejected";
  reason: string; gap?: CloudGap; rows: VerifiedPeopleRow[]; trace: TraceStep[]; lease?: CloudLease;
};

const stamp = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 16) + "+08:00";
const metricNames = [["people", "曝光人数"], ["newSaves", "新增收藏"], ["newReviews", "新增评价"]] as const;

export async function runCloudRoute(driver: CloudDriver, input: {
  task: CloudRouteTask; environment: CloudEnvironment; leases: CloudLease[]; clock: () => number; maxSteps?: number;
}): Promise<CloudRouteResult> {
  const {task, environment, clock} = input;
  const trace: TraceStep[] = [];
  let lease: CloudLease | undefined;
  const end = (status: CloudRouteResult["status"], reason: string, gap?: CloudGap, rows: VerifiedPeopleRow[] = []): CloudRouteResult => {
    if (lease?.active) lease = releaseEnvironmentLease(lease, status === "verified" ? "completed" : status + ":" + (gap ?? reason), clock());
    return {status, reason, gap, rows, trace, lease};
  };
  if ((environment.reviewStatus ?? "unverified") !== "verified") return end("rejected", "持久环境未核验，不开始操作");
  let obs = await driver.observe();
  const located = locateEnvironmentWindow(obs.windows, {environmentAlias: environment.alias, persistentId: environment.persistentId, targetStore: task.merchant});
  trace.push({at: obs.at, seen: "windows:" + obs.windows.length, decision: {type: "locate", reason: located.status}});
  if (located.status === "identity_conflict") return end("stopped", "环境内可见商户与目标店不符", "身份冻结");
  if (located.status === "not_found") return end("stopped", "未找到指定持久环境的窗口（可能为新实例或持久标识变化）", "报表不可达");
  if (located.status === "ambiguous") return end("stopped", located.reason, "分店待核");
  const acquired = acquireEnvironmentLease({environment, task: {id: task.id, seat: task.seat, environmentAlias: environment.alias,
    targetStore: task.store, platform: task.platform, businessDay: task.businessDay}, leases: input.leases, now: clock()});
  if (acquired.status !== "acquired") return end(acquired.status === "occupied" ? "stopped" : "rejected", acquired.reason);
  lease = acquired.lease;

  const memory = new Map<string, {cancelClicked?: boolean; spacePressed?: boolean}>();
  let selected: number | undefined, selectedText = "", confirmed = false, waits = 0, stale = 0;
  const act = async (action: CloudAction, decision: TraceStep["decision"]) => {
    trace.push({at: obs.at, seen: "act", decision});
    await driver.act(action);
  };
  for (let step = 0; step < (input.maxSteps ?? 40); step++) {
    if (step) obs = await driver.observe();
    if (obs.userActive) {
      lease = invalidateEnvironmentLease(lease!, {type: "user_takeover", at: clock()});
      trace.push({at: obs.at, seen: "user", decision: {type: "wait", reason: "user_took_control"}});
      return end("suspended", "用户接管，已撤销旧定位；交还后须重新定位环境并复核商户");
    }
    if (obs.focusedAlias !== environment.alias) return end("stopped", "观察窗口不属于绑定环境", "分店待核");
    const dialog = obs.systemDialog;
    const mem = dialog ? memory.get(dialog.kind + ":" + (dialog.layer ?? 1)) ?? {} : {};
    const guided = dialog ? {...dialog, cancelClicked: dialog.cancelClicked || mem.cancelClicked, spacePressed: dialog.spacePressed || mem.spacePressed} : undefined;
    const next = nextCloudAction({now: clock(), screenshotAt: obs.at, userActive: obs.userActive, loading: obs.loading, systemDialog: guided});
    trace.push({at: obs.at, seen: dialog ? "dialog:" + dialog.kind + ":" + (dialog.layer ?? 1) : obs.report ? "report" : obs.picker ? "picker" : "page", decision: next});
    if (next.type === "click" || next.type === "key") {
      if (dialog) memory.set(dialog.kind + ":" + (dialog.layer ?? 1), {...mem, cancelClicked: mem.cancelClicked || next.target === "cancel", spacePressed: mem.spacePressed || next.type === "key"});
      await act(next.type === "key" ? {type: "key", key: "space", target: "cancel"} : {type: "click", target: next.target}, next);
      continue;
    }
    if (next.type === "stop") {
      const gap: CloudGap = next.reason === "unapproved_terms_or_payment"
        ? dialog?.kind === "payment" ? "费用提示" : dialog?.kind === "agreement" ? "需要授权" : "升级遮挡"
        : next.reason === "unknown_intro_terms" ? "需要授权" : "原生弹窗";
      return end("stopped", next.reason, gap);
    }
    if (next.type === "wait") {
      if (++waits > 3) return end("stopped", "页面持续加载", "报表不可达");
      continue;
    }
    if (next.reason === "stale_or_missing_view") {
      if (++stale > 2) return end("stopped", "画面过期，无法确认当前控件", "报表不可达");
      continue;
    }
    if (obs.report) {
      const merchant = pageTextAsData(obs.report.merchant).text;
      const day = obs.report.rangeStart === obs.report.rangeEnd ? obs.report.rangeStart : "";
      const identity = selected !== undefined
        ? validateMerchantConfirmation({targetStore: task.merchant, candidateText: selectedText, selectionMarked: confirmed,
          confirmInSameCard: confirmed, confirmVisible: confirmed, navigationOccurred: !!obs.navigated, landingMerchant: merchant,
          reportDay: day, expectedDay: task.businessDay})
        : !sameMerchant(merchant, task.merchant) ? {status: "rejected", reason: "选中或落地商户全名不符"} as const
        : day !== task.businessDay ? {status: "rejected", reason: "报表业务日不符"} as const : {status: "confirmed"} as const;
      trace.push({at: obs.at, seen: "identity", decision: {type: "verify", reason: identity.status === "confirmed" ? "confirmed" : identity.reason}});
      if (identity.status === "rejected") return end("rejected", identity.reason.includes("业务日") ? identity.reason : "落地商户全名与目标店不符：" + identity.reason, identity.reason.includes("业务日") ? "日期待核" : "分店待核");
      if (identity.status !== "confirmed") return end("stopped", identity.reason, "分店待核");
      const scope: Omit<EvidenceScope, "metric"> = {organization: task.organization, project: task.project, seat: task.seat,
        environmentAlias: environment.alias, brand: environment.brand, store: task.store, platform: task.platform,
        accountAlias: task.accountAlias, businessDay: task.businessDay, unit: "人数", definitionVersion: "02 参谋核验 V3"};
      const values: Record<string, number | null> = {};
      for (const [key, metric] of metricNames) {
        const checked = validateBusinessEvidence({...scope, metric, expectedMerchant: task.merchant},
          {...scope, metric, batchId: task.requestId, revision: 1, value: obs.report.metrics[key], rangeStart: obs.report.rangeStart,
            rangeEnd: obs.report.rangeEnd, capturedAt: obs.at, visibleMerchant: merchant, evidenceRef: obs.report.evidenceRef}, clock());
        if (checked.status === "rejected") return end("rejected", "证据校验未通过：" + checked.reason, "分店待核");
        values[key] = checked.status === "accepted" ? checked.value : null;
      }
      return end("verified", "环境、商户、业务日与指标逐项复核通过", undefined, [{
        store: task.store, platform: task.platform, day: task.businessDay, captured: stamp(obs.at), source: "02 云电脑 " + environment.alias,
        people: values.people, newSaves: values.newSaves, newReviews: values.newReviews, identity: "verified",
        environment: environment.alias, persistentId: environment.persistentId, merchant, evidenceRef: obs.report.evidenceRef, requestId: task.requestId,
      }]);
    }
    if (!obs.picker) return end("stopped", "未读到商户列表或报表", "报表不可达");
    const picker = obs.picker;
    if (selected === undefined) {
      const pick = evaluateMerchantPicker({listVisible: picker.listVisible, loginRequired: picker.loginRequired, targetStore: task.merchant, candidates: picker.candidates});
      trace.push({at: obs.at, seen: "picker", decision: {type: pick.status, reason: pick.selectionAllowed ? "unique_full_name" : pick.reason}});
      if (!pick.selectionAllowed) return end("stopped", pick.reason, pick.status === "login_required" ? "登录失效" : "分店待核");
      selected = pick.index;
      selectedText = picker.candidates[pick.index].text;
      await act({type: "click", target: "merchant", index: pick.index}, {type: "click", target: "merchant", reason: "unique_full_name"});
      continue;
    }
    if (picker.selectedIndex !== selected || picker.hoverOnly) return end("stopped", "只有悬停或未核到选中标记", "分店待核");
    if (!picker.confirm) return end("stopped", "未读到同卡确定按钮", "分店待核");
    const plan = planVisibleControlAction({container: picker.container, control: picker.confirm});
    trace.push({at: obs.at, seen: "confirm", decision: plan});
    if (plan.type === "scroll") {
      await act({type: "scroll", target: "container", delta: plan.delta}, plan);
      continue;
    }
    if (plan.type !== "click") return end("stopped", plan.reason, "分店待核");
    if (!picker.confirm.inSameCard || !picker.confirm.visible) return end("stopped", "确定按钮不在同一商户卡片", "分店待核");
    if (confirmed) return end("stopped", "已点确定但页面未跳转", "报表不可达");
    confirmed = true;
    await act({type: "click", target: "confirm"}, {type: "click", target: "confirm", reason: "selection_verified_same_card"});
  }
  return end("stopped", "步骤超过上限", "报表不可达");
}
