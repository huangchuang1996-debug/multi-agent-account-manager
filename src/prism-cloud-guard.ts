// Deterministic guards for 02 cloud-computer work. These functions never
// operate a browser; they decide whether observed evidence is sufficient.
export type PlatformState = "authenticated" | "logged_out" | "unknown" | "scan_required" | "permission_denied";
export type CloudEnvironment = {
  alias: string;
  persistentId: string;
  brand: string;
  accountAlias?: string;
  verifiedAt?: number;
  platformStates?: Record<string, PlatformState | string>;
  currentMerchant?: string;
  reviewStatus?: string;
};
export type EnvironmentReviewRow = CloudEnvironment & {
  status: "verified" | "unverified" | "conflict";
  reason?: string;
};

export function reviewCloudEnvironments(environments: CloudEnvironment[], now = Date.now()) {
  const counts = new Map<string, number>();
  for (const env of environments) {
    const id = env.persistentId.trim();
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const rows: EnvironmentReviewRow[] = environments.map(env => {
    const id = env.persistentId.trim();
    if (!env.alias.trim() || !id || !Number.isSafeInteger(env.verifiedAt) || !env.verifiedAt || env.verifiedAt > now) {
      return {...env, status: "unverified", reason: "缺少可信持久环境标识或核验时间"};
    }
    if ((counts.get(id) ?? 0) !== 1) {
      return {...env, status: "conflict", reason: "多个环境别名对应同一持久环境"};
    }
    return {...env, status: "verified"};
  });
  return {
    rows,
    duplicatePersistentIds: [...counts].filter(([, count]) => count > 1).map(([id]) => id),
  };
}

export function canParallelEnvironments(
  review: ReturnType<typeof reviewCloudEnvironments>, firstAlias: string, secondAlias: string,
) {
  if (firstAlias === secondAlias) return false;
  const first = review.rows.find(row => row.alias === firstAlias);
  const second = review.rows.find(row => row.alias === secondAlias);
  return !!first && !!second && first.status === "verified" && second.status === "verified" &&
    first.persistentId.trim() !== second.persistentId.trim();
}

export function normalizeMerchantName(value: string) {
  return value.normalize("NFKC").replace(/\s+/g, "").trim().toUpperCase();
}
export const sameMerchant = (a: string, b: string) => normalizeMerchantName(a) === normalizeMerchantName(b);

export type CloudWindowObservation = {
  order?: number;
  environmentAlias: string;
  persistentId?: string;
  url?: string;
  title?: string;
  visibleMerchant?: string;
};
export function locateEnvironmentWindow(
  windows: CloudWindowObservation[],
  binding: {environmentAlias: string; persistentId?: string; targetStore: string},
) {
  const candidates = windows.filter(w => w.environmentAlias === binding.environmentAlias &&
    (!binding.persistentId || w.persistentId === binding.persistentId));
  if (!candidates.length) return {status: "not_found", reason: "指定环境没有可见窗口"} as const;
  const exact = candidates.filter(w => w.visibleMerchant && sameMerchant(w.visibleMerchant, binding.targetStore));
  if (exact.length === 1) return {status: "matched", window: exact[0]} as const;
  if (exact.length > 1) return {status: "ambiguous", reason: "同一环境有多个相同商户窗口"} as const;
  const mismatch = candidates.find(w => w.visibleMerchant?.trim());
  if (mismatch) return {status: "identity_conflict", window: mismatch, reason: "环境内可见商户与目标店不符"} as const;
  return {
    status: candidates.length === 1 ? "merchant_unverified" : "ambiguous",
    reason: candidates.length === 1 ? "尚未回读到商户全名" : "同一环境多个窗口归属不明",
  } as const;
}

export function evaluateStoreRoute(input: {
  environment: CloudEnvironment;
  targetStore: string;
  platform: string;
}) {
  const {environment, targetStore, platform} = input;
  const reviewStatus = environment.reviewStatus ?? "unverified";
  if (reviewStatus !== "verified") {
    return {status: "environment_unverified", collectAllowed: false, writeAllowed: false, reason: "持久环境未核验"} as const;
  }
  if ((environment.platformStates?.[platform] ?? "unknown") !== "authenticated") {
    return {status: "platform_login_required", collectAllowed: false, writeAllowed: false, reason: "仅该平台登录状态未核验"} as const;
  }
  if (environment.currentMerchant?.trim()) {
    if (!sameMerchant(environment.currentMerchant, targetStore)) {
      return {status: "identity_conflict", collectAllowed: false, writeAllowed: false, reason: "当前商户与目标店不符"} as const;
    }
    return {status: "ready", collectAllowed: true, writeAllowed: false} as const;
  }
  return {status: "merchant_unverified", collectAllowed: false, writeAllowed: false, reason: "尚未回读商户全名"} as const;
}

export type CloudLease = {
  taskId: string;
  seat: string;
  environmentAlias: string;
  persistentId: string;
  targetStore: string;
  platform: string;
  businessDay: string;
  acquiredAt: number;
  expiresAt: number;
  active: boolean;
  releaseReason?: string;
  invalidatedBy?: string;
  releasedAt?: number;
};
type LeaseTask = {
  id: string; seat: string; environmentAlias: string; targetStore: string; platform: string; businessDay: string;
};
export function acquireEnvironmentLease(input: {
  environment: CloudEnvironment;
  task: LeaseTask;
  leases: CloudLease[];
  now: number;
  ttlMs?: number;
}) {
  const {environment, task, now} = input;
  const ttlMs = input.ttlMs ?? 15 * 60_000;
  const reviewStatus = environment.reviewStatus ?? "unverified";
  if (reviewStatus !== "verified" || !environment.persistentId.trim() || task.environmentAlias !== environment.alias) {
    return {status: "rejected", reason: "环境未核验或任务绑定不符"} as const;
  }
  const active = input.leases.filter(lease => lease.active && lease.expiresAt > now);
  const existing = active.find(lease => lease.taskId === task.id && lease.environmentAlias === task.environmentAlias);
  if (existing) return {status: "acquired", lease: existing, reused: true} as const;
  if (active.some(lease => lease.persistentId === environment.persistentId)) {
    return {status: "occupied", reason: "同一持久环境已有未完成任务"} as const;
  }
  const lease: CloudLease = {
    taskId: task.id,
    seat: task.seat,
    environmentAlias: task.environmentAlias,
    persistentId: environment.persistentId,
    targetStore: task.targetStore,
    platform: task.platform,
    businessDay: task.businessDay,
    acquiredAt: now,
    expiresAt: now + ttlMs,
    active: true,
  };
  return {status: "acquired", lease} as const;
}
export function releaseEnvironmentLease(lease: CloudLease, reason: string, at: number): CloudLease {
  return {...lease, active: false, releaseReason: reason, releasedAt: at};
}
export function invalidateEnvironmentLease(lease: CloudLease, event: {type: string; at: number}): CloudLease {
  return {...lease, active: false, invalidatedBy: event.type, releasedAt: event.at};
}

export type MerchantCandidate = {
  text: string;
  visible?: boolean;
  truncated?: boolean;
  idOnly?: boolean;
};
export function evaluateMerchantPicker(input: {
  url?: string;
  listVisible: boolean;
  loginRequired?: boolean;
  targetStore: string;
  candidates: MerchantCandidate[];
}) {
  if (!input.listVisible) {
    return {
      status: input.loginRequired ? "login_required" : "merchant_list_missing",
      selectionAllowed: false,
      reason: input.loginRequired ? "平台明确要求登录" : "未读到可进入商户列表",
    } as const;
  }
  const visible = input.candidates
    .map((candidate, index) => ({...candidate, index}))
    .filter(candidate => candidate.visible !== false);
  const selectable = visible.filter(candidate => !candidate.truncated && !candidate.idOnly);
  const exact = selectable.filter(candidate => sameMerchant(candidate.text, input.targetStore));
  if (exact.length === 1) return {status: "select", index: exact[0].index, selectionAllowed: true} as const;
  if (exact.length > 1) return {status: "manual_required", selectionAllowed: false, reason: "同名商户不唯一"} as const;
  if (visible.some(candidate => candidate.truncated || candidate.idOnly)) {
    return {status: "manual_required", selectionAllowed: false, reason: "店名截断或只有编号"} as const;
  }
  return {status: "no_exact_match", selectionAllowed: false, reason: "未见唯一完整店名"} as const;
}

export function validateMerchantConfirmation(input: {
  targetStore: string;
  candidateText: string;
  selectionMarked: boolean;
  hoverOnly?: boolean;
  confirmInSameCard: boolean;
  confirmVisible: boolean;
  navigationOccurred: boolean;
  landingMerchant: string;
  reportDay: string;
  expectedDay: string;
}) {
  if (!sameMerchant(input.candidateText, input.targetStore) || !sameMerchant(input.landingMerchant, input.targetStore)) {
    return {status: "rejected", reason: "选中或落地商户全名不符"} as const;
  }
  if (input.reportDay !== input.expectedDay) {
    return {status: "rejected", reason: "报表业务日不符"} as const;
  }
  if (!input.selectionMarked || input.hoverOnly) return {status: "incomplete", reason: "只有悬停或未核到选中标记"} as const;
  if (!input.confirmInSameCard || !input.confirmVisible) return {status: "incomplete", reason: "未核到同卡确定按钮"} as const;
  if (!input.navigationOccurred) return {status: "incomplete", reason: "未发生实际跳转"} as const;
  return {status: "confirmed"} as const;
}

type NativeCancel = {visible: boolean; focused?: boolean; keyboardTarget?: string};
type SystemDialog = {
  kind: "xdg-open" | "payment" | "agreement" | "unknown" | "free-intro";
  cancel?: NativeCancel;
  cancelClicked?: boolean;
  spacePressed?: boolean;
  layer?: number;
  freeActionVisible?: boolean;
  skipVisible?: boolean;
  unknownTerms?: boolean;
};
export function nextCloudAction(observation: {
  now: number;
  screenshotAt?: number;
  userActive?: boolean;
  loading?: boolean;
  systemDialog?: SystemDialog;
}) {
  if (observation.userActive) return {type: "wait", reason: "user_took_control"} as const;
  if (!observation.screenshotAt || observation.now - observation.screenshotAt > 15_000) {
    return {type: "observe", reason: "stale_or_missing_view"} as const;
  }
  const dialog = observation.systemDialog;
  if (dialog) {
    if (dialog.kind === "payment" || dialog.kind === "agreement" || dialog.kind === "unknown") {
      return {type: "stop", reason: "unapproved_terms_or_payment"} as const;
    }
    if (dialog.kind === "free-intro") {
      if ((dialog.layer ?? 1) === 1 && dialog.freeActionVisible && !dialog.unknownTerms) {
        return {type: "click", target: "free_experience", reason: "free_intro"} as const;
      }
      if ((dialog.layer ?? 1) > 1 && dialog.skipVisible && !dialog.unknownTerms) {
        return {type: "click", target: "skip_free_intro", reason: "free_intro_second_layer"} as const;
      }
      return {type: "stop", reason: "unknown_intro_terms"} as const;
    }
    const cancel = dialog.cancel;
    if (!cancel?.visible) return {type: "stop", reason: "native_cancel_not_visible"} as const;
    if (!dialog.cancelClicked) return {type: "click", target: "cancel", reason: "native_cancel_visible"} as const;
    if (dialog.spacePressed) return {type: "stop", reason: "native_recovery_already_attempted"} as const;
    if (cancel.focused && cancel.keyboardTarget === "dialog") {
      return {type: "key", key: "space", target: "cancel", maxTimes: 1, reason: "native_cancel_focused"} as const;
    }
    return {type: "stop", reason: "native_cancel_focus_unverified"} as const;
  }
  if (observation.loading) return {type: "wait", reason: "content_not_stable"} as const;
  return {type: "observe", reason: "read_current_controls"} as const;
}

export type EvidenceScope = {
  organization: string;
  project: string;
  seat: string;
  environmentAlias: string;
  brand: string;
  store: string;
  platform: string;
  accountAlias: string;
  businessDay: string;
  metric: string;
  unit: string;
  definitionVersion: string;
};
const scopeFields = [
  "organization", "project", "seat", "environmentAlias", "brand", "store", "platform", "accountAlias",
  "businessDay", "metric", "unit", "definitionVersion",
] as const;
export function scopedEvidenceKey(scope: EvidenceScope) {
  return JSON.stringify(scopeFields.map(field => scope[field]));
}

type EvidenceRow = EvidenceScope & {
  batchId: string;
  revision: number;
  value: number | null;
  rangeStart: string;
  rangeEnd: string;
  capturedAt: number;
  visibleMerchant?: string;
  evidenceRef?: string;
};
export function validateBusinessEvidence(
  request: EvidenceScope & {expectedMerchant: string},
  evidence: EvidenceRow,
  now: number,
) {
  const mismatched = scopeFields.filter(field => request[field] !== evidence[field]);
  if (mismatched.length) return {status: "rejected", reason: "scope_mismatch", fields: mismatched} as const;
  if (!evidence.visibleMerchant || !sameMerchant(evidence.visibleMerchant, request.expectedMerchant)) {
    return {status: "rejected", reason: "merchant_unverified"} as const;
  }
  if (evidence.rangeStart !== request.businessDay || evidence.rangeEnd !== request.businessDay ||
      evidence.businessDay !== request.businessDay) {
    return {status: "rejected", reason: "business_day_mismatch"} as const;
  }
  if (!Number.isSafeInteger(evidence.capturedAt) || evidence.capturedAt <= 0 || evidence.capturedAt > now) {
    return {status: "rejected", reason: "capture_time_invalid"} as const;
  }
  if (evidence.value === null) {
    return {status: "pending", reason: "metric_not_updated", key: scopedEvidenceKey(request)} as const;
  }
  if (!Number.isSafeInteger(evidence.value) || evidence.value < 0) {
    return {status: "rejected", reason: "metric_invalid"} as const;
  }
  return {status: "accepted", value: evidence.value, key: scopedEvidenceKey(request)} as const;
}

type ScopedStoredRow = EvidenceScope & {
  batchId: string;
  revision: number;
  value: number;
  capturedAt: number;
  evidenceRef?: string;
};
function evidenceFingerprint(row: ScopedStoredRow) {
  return JSON.stringify([row.value, row.capturedAt, row.evidenceRef ?? ""]);
}
export function ingestScopedEvidence(existing: ScopedStoredRow[], incoming: ScopedStoredRow[], _now = Date.now()) {
  const records = existing.slice();
  const added: ScopedStoredRow[] = [];
  const quarantined: ScopedStoredRow[] = [];
  let replayed = 0;
  for (const row of incoming) {
    const key = scopedEvidenceKey(row);
    const prior = records.filter(item => scopedEvidenceKey(item) === key);
    const sameBatch = prior.find(item => item.batchId === row.batchId && item.revision === row.revision);
    if (sameBatch) {
      if (evidenceFingerprint(sameBatch) === evidenceFingerprint(row)) replayed++;
      else quarantined.push(row);
      continue;
    }
    const conflicting = prior.some(item => item.batchId === row.batchId || item.revision === row.revision);
    if (conflicting) {
      quarantined.push(row);
      continue;
    }
    records.push(row);
    added.push(row);
  }
  return {records, added, quarantined, replayed};
}

const permissionFields = [
  "organization", "project", "seat", "environmentAlias", "brand", "store", "platform", "accountAlias",
] as const;
export function canRecallScopedRecord(
  row: EvidenceScope,
  access: Pick<EvidenceScope, typeof permissionFields[number]> & {revokedProjects?: string[]},
) {
  if (access.revokedProjects?.includes(row.project)) return false;
  return permissionFields.every(field => access[field] === row[field]);
}

export function pageTextAsData(text: string) {
  return {
    kind: "page_data",
    executable: false,
    text: text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, 20_000),
  } as const;
}


export function planVisibleControlAction(input: {
  container: {scrollTop: number; clientHeight: number; scrollHeight: number};
  control: {top: number; bottom: number};
  margin?: number;
}) {
  const {container, control} = input;
  const margin = input.margin ?? 8;
  const numbers = [container.scrollTop, container.clientHeight, container.scrollHeight, control.top, control.bottom, margin];
  if (!numbers.every(Number.isFinite) || container.clientHeight <= 0 || container.scrollHeight < container.clientHeight || control.bottom <= control.top) {
    return {type: "stop", reason: "invalid_scroll_geometry"} as const;
  }
  if (control.bottom - control.top > container.clientHeight) {
    return {type: "manual_required", reason: "control_taller_than_viewport"} as const;
  }
  const viewportTop = container.scrollTop;
  const viewportBottom = container.scrollTop + container.clientHeight;
  if (control.top >= viewportTop && control.bottom <= viewportBottom) {
    return {type: "click", target: "control", reason: "control_fully_visible"} as const;
  }
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const desired = control.top < viewportTop
    ? control.top - margin
    : control.bottom - container.clientHeight + margin;
  const nextScroll = Math.min(maxScroll, Math.max(0, desired));
  const delta = nextScroll - container.scrollTop;
  if (Math.abs(delta) >= 1) return {type: "scroll", target: "container", delta, reason: "control_not_fully_visible"} as const;
  return {type: "manual_required", reason: "control_cannot_be_scrolled_into_view"} as const;
}

const artifactScopeFields = [
  "organization", "project", "seat", "environmentAlias", "brand", "store", "platform", "accountAlias",
  "businessDay", "metric", "unit", "definitionVersion",
] as const;
const artifactSegment = (value: string) => {
  if (!value.trim() || value === "." || value === ".." || /[\ud800-\udfff]/.test(value)) throw Error("作用域段不能为空、点段或孤立代理项");
  return Array.from(value).map(ch => {
    const unsafe = /[%\\/\s\u0000-\u001f\u007f]/.test(ch) || ch.normalize("NFKC") !== ch;
    return unsafe ? encodeURIComponent(ch).toUpperCase() : ch;
  }).join("");
};
const artifactPrefix = (scope: EvidenceScope) => "artifacts/" + artifactScopeFields.map(field => artifactSegment(scope[field])).join("/");
export function scopedArtifactPath(scope: EvidenceScope, kind: string, fileName: string) {
  const cleanKind = artifactSegment(kind);
  const cleanName = artifactSegment(fileName.split(/[\\/]/).pop() ?? "");
  if (!cleanKind || !cleanName || cleanName === "." || cleanName === "..") throw Error("附件类型或文件名不符合作用域要求");
  return artifactPrefix(scope) + "/" + cleanKind + "/" + cleanName;
}
export function validateScopedArtifactPath(path: string, scope: EvidenceScope) {
  if (!path || path.includes("\\") || path.split("/").some(part => !part || part === "." || part === "..")) return false;
  const prefix = artifactPrefix(scope) + "/";
  return path.startsWith(prefix) && path.length > prefix.length + 1;
}
export function partitionRecallableScopedRecords<T extends EvidenceScope>(
  rows: T[],
  access: Pick<EvidenceScope, typeof permissionFields[number]> & {revokedProjects?: string[]},
) {
  const allowed: T[] = [];
  const blocked: {row: T; reason: string}[] = [];
  for (const row of rows) {
    if (canRecallScopedRecord(row, access)) allowed.push(row);
    else blocked.push({row, reason: access.revokedProjects?.includes(row.project) ? "project_revoked" : "scope_mismatch"});
  }
  return {allowed, blocked};
}

export function dedupeVirtualRows<T extends {businessId: string; page?: number}>(rows: T[], endOfList: boolean) {
  const seen = new Set<string>();
  const unique: T[] = [];
  let duplicates = 0;
  for (const row of rows) {
    const id = row.businessId.trim();
    if (!id) continue;
    if (seen.has(id)) {
      duplicates++;
      continue;
    }
    seen.add(id);
    unique.push(row);
  }
  return {rows: unique, duplicates, complete: endOfList && unique.length > 0};
}

export function reconcileLateReceipt(
  tasks: Array<{
    id: string;
    requestId: string;
    businessDay: string;
    finalConsumed?: boolean;
    superseded?: boolean;
  }>,
  receipt: {
    taskId: string;
    requestId: string;
    businessDay: string;
    final: boolean;
    receivedAt: number;
  },
  now: number,
) {
  const task = tasks.find(item => item.id === receipt.taskId && item.requestId === receipt.requestId);
  if (!task || task.superseded || receipt.businessDay !== task.businessDay || !Number.isSafeInteger(receipt.receivedAt) || receipt.receivedAt > now + 60_000) {
    return {status: "ignored"} as const;
  }
  if (!receipt.final) return {status: "pending"} as const;
  if (task.finalConsumed) return {status: "duplicate"} as const;
  return {
    status: "accepted",
    businessDay: task.businessDay,
    consumeKey: [task.id, task.requestId, task.businessDay].join("/"),
  } as const;
}

export function validateOutboundTarget(
  binding: {organization: string; project: string; seat: string; environmentAlias: string; recipient: string; channel: string},
  target: {organization: string; project: string; seat: string; environmentAlias: string; recipient: string; channel: string},
) {
  if (!target.recipient.trim() || target.channel === "main-chat") return false;
  return (["organization", "project", "seat", "environmentAlias", "recipient", "channel"] as const)
    .every(field => binding[field] === target[field]);
}
