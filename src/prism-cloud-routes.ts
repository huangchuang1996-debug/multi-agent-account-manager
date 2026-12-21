import { evaluateStoreRoute, reviewCloudEnvironments, sameMerchant, type CloudEnvironment } from "./prism-cloud-guard";
import { isSensitive } from "./prism-business-collector";

// Documented incident: a 江南公社 window showed the 苏杭汇 merchant. Until a
// persistent cloud-environment inventory proves a new binding, this store is
// frozen across both report platforms while other stores continue.
const jiangnanConflict: CloudEnvironment = {
  alias: "env-jiangnan-incident",
  persistentId: "persist-jiangnan-incident",
  brand: "江南公社",
  accountAlias: "acc-env-jiangnan-incident",
  verifiedAt: 1,
  reviewStatus: "verified",
  platformStates: {"抖音来客": "authenticated", "美团经营宝": "authenticated"},
  currentMerchant: "苏杭汇(昆山首创奥特莱斯店)",
};

export function advisorRouteDecision(store: string, platform: string, environment?: CloudEnvironment) {
  if (environment) return evaluateStoreRoute({environment, targetStore: store, platform});
  if (store === "江南公社") {
    return evaluateStoreRoute({environment: jiangnanConflict, targetStore: store, platform});
  }
  return {
    status: "environment_unverified",
    collectAllowed: false,
    writeAllowed: false,
    reason: "云电脑持久环境未登记",
  } as const;
}

export function frozenAdvisorRoute(store: string, platform: string, environment?: CloudEnvironment) {
  return advisorRouteDecision(store, platform, environment).status === "identity_conflict";
}

export function selectAdvisorEnvironment(store: string, environments: CloudEnvironment[] = [], now = Date.now()) {
  const reviewed = reviewCloudEnvironments(environments, now).rows;
  const candidates = reviewed.filter(env => env.brand.trim()
    ? sameMerchant(env.brand, store)
    : !!env.currentMerchant?.trim() && sameMerchant(env.currentMerchant, store));
  if (candidates.length > 1) return {ambiguous: true as const, environment: undefined};
  const environment = candidates[0];
  return {
    ambiguous: false as const,
    environment: environment ? {...environment, reviewStatus: environment.status} : undefined,
  };
}

// The inventory is negative/positive evidence for the registered cloud route.
// A route with no inventory row still uses the pre-existing local 02 side-chat
// path; it is shown as unregistered and is never claimed to be cloud-isolated.
export function advisorRouteDecisionFromInventory(
  store: string, platform: string, environments: CloudEnvironment[] = [], now = Date.now(),
) {
  const selected = selectAdvisorEnvironment(store, environments, now);
  if (selected.ambiguous) {
    return {
      status: "environment_unverified", collectAllowed: false, writeAllowed: false,
      reason: "同店绑定的云电脑环境不唯一",
    } as const;
  }
  if (selected.environment) return evaluateStoreRoute({environment: selected.environment, targetStore: store, platform});
  return advisorRouteDecision(store, platform);
}

function advisorRouteBlocked(store: string, platform: string, environments: CloudEnvironment[], now: number) {
  const selected = selectAdvisorEnvironment(store, environments, now);
  if (!selected.environment && !selected.ambiguous) return frozenAdvisorRoute(store, platform);
  return !advisorRouteDecisionFromInventory(store, platform, environments, now).collectAllowed;
}

export function partitionFrozenAdvisorRows<T extends {
  store: string; platform: string;
  people?: number | null; newSaves?: number | null; newReviews?: number | null;
}>(rows: T[], environments?: CloudEnvironment[], now = Date.now()) {
  const accepted: T[] = [], frozen: T[] = [];
  for (const row of rows) {
    const carriesMetric = [row.people, row.newSaves, row.newReviews].some(v => v !== null && v !== undefined);
    const blocked = environments === undefined
      ? frozenAdvisorRoute(row.store, row.platform)
      : advisorRouteBlocked(row.store, row.platform, environments, now);
    (blocked && carriesMetric ? frozen : accepted).push(row);
  }
  return {accepted, frozen};
}

export const advisorRoutes: [string, string][] = [
  ["苏杭汇", "抖音来客"], ["苏杭汇", "美团经营宝"],
  ["江南公社", "抖音来客"], ["江南公社", "美团经营宝"],
  ["海屿季", "抖音来客"], ["海屿季", "美团经营宝"],
  ["芝小官", "抖音来客"], ["芝小官", "美团经营宝"],
  ["PARTYKING星悦里", "抖音来客"], ["PARTYKING钜潮荟", "抖音来客"],
];

// 1429C 逐平台展示口径：真实错店、重复环境、未登录、协议/报表权限、需扫码、
// 身份已核等独立分类，一行一因一策。江南公社旧事故在「无持久环境记录」时
// 只能显示历史错店待核——不宣称当前错店或封号；「需扫码」只在已核验环境的
// 官方页状态证实时出现。冻结/授权判定不变，仅展示层细分。
export const CLOUD_KIND_LABEL: Record<string, string> = {
  ready: "身份已核",
  "history-incident": "历史错店待核",
  "wrong-store": "真实错店冻结",
  "duplicate-env": "重复环境",
  "env-unverified": "环境未核验",
  "scan-required": "需扫码",
  "logged-out": "未登录",
  "platform-unverified": "平台未核验",
  permission: "协议/报表权限",
  "merchant-unverified": "商户未核",
  unregistered: "未登记",
};
const CLOUD_KIND_NEXT: Record<string, string> = {
  ready: "—",
  "history-incident": "登记本环境官方页核验后再判当前错店或解除冻结",
  "wrong-store": "核对环境绑定与商户归属；无点击解冻入口，走人工复核",
  "duplicate-env": "合并或注销重复环境登记后重核",
  "env-unverified": "补可信持久标识与核验时间后重核",
  "scan-required": "本环境官方页已证实需扫码，扫码登录后重核",
  "logged-out": "重新登录该平台后重核",
  "platform-unverified": "在本环境官方页核对登录状态",
  permission: "开通协议/报表权限后重核",
  "merchant-unverified": "回读商户全名后重核",
  unregistered: "登记持久环境后才可云端隔离取数",
};

export function advisorCloudRouteRows(environments: CloudEnvironment[] = [], now = Date.now()) {
  return advisorRoutes.map(([store, platform]) => {
    const selected = selectAdvisorEnvironment(store, environments, now);
    const environment = selected.environment;
    const decision = advisorRouteDecisionFromInventory(store, platform, environments, now);
    const platformState = environment?.platformStates?.[platform] ?? "";
    // 历史事故行：江南公社无登记环境时命中既有事故兜底——只能显示历史待核。
    const incidentOnly = !environment && !selected.ambiguous && store === "江南公社" && decision.status === "identity_conflict";
    const kind = incidentOnly ? "history-incident"
      : selected.ambiguous || environment?.status === "conflict" ? "duplicate-env"
      : environment?.status === "unverified" ? "env-unverified"
      : decision.status === "identity_conflict" ? "wrong-store"
      : decision.status === "ready" ? "ready"
      : platformState === "scan_required" ? "scan-required"
      : platformState === "permission_denied" ? "permission"
      : platformState === "logged_out" ? "logged-out"
      : decision.status === "platform_login_required" ? "platform-unverified"
      : decision.status === "merchant_unverified" ? "merchant-unverified"
      : "unregistered";
    const label = CLOUD_KIND_LABEL[kind] ?? kind;
    const reason = kind === "history-incident"
      ? "旧事故记录：江南公社窗口曾显示他店商户；当前无持久环境记录，不判当前错店或封号"
      : kind === "wrong-store" ? `已登记环境当前商户「${environment?.currentMerchant ?? "?"}」与目标店不符`
      : kind === "duplicate-env" ? (environment?.status === "conflict" ? "多个环境别名对应同一持久标识" : "同店绑定环境不唯一")
      : kind === "env-unverified" ? (environment?.reason ?? decision.reason ?? "持久环境未核验")
      : kind === "scan-required" ? "本环境官方页已证实该平台需扫码"
      : kind === "permission" ? "该平台协议/报表权限未开通"
      : kind === "logged-out" ? "该平台已登出需重新登录"
      : kind === "platform-unverified" ? "该平台登录状态未核验"
      : decision.reason ?? "待核验";
    return {
      store, platform, decision, label, kind, reason,
      nextStep: CLOUD_KIND_NEXT[kind] ?? "人工复核",
      environmentAlias: environment?.alias ?? (store === "江南公社" ? jiangnanConflict.alias : "未登记"),
    };
  });
}

const cloudStores = new Set(advisorRoutes.map(([store]) => store));
const cloudPlatforms = new Set(advisorRoutes.map(([, platform]) => platform));
function cleanCloudText(value: unknown, name: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw Error(`云电脑环境${name}格式无效`);
  }
  const text = value.trim();
  if (isSensitive(text) || /https?:\/\//i.test(text)) throw Error(`云电脑环境${name}含敏感信息或链接`);
  return text;
}
function cloudEnvironmentFromRecord(raw: Record<string, unknown>, now: number): CloudEnvironment {
  const alias = cleanCloudText(raw.alias, "代号", 64);
  const persistentId = cleanCloudText(raw.persistentId, "持久标识", 128);
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._:-]{7,127}$/u.test(persistentId)) throw Error("云电脑环境持久标识格式无效");
  const brand = cleanCloudText(raw.brand, "目标门店", 80);
  if (!cloudStores.has(brand)) throw Error("云电脑环境目标门店不在五品牌六店范围");
  const verifiedAt = raw.verifiedAt;
  if (!Number.isSafeInteger(verifiedAt) || (verifiedAt as number) <= 0 || (verifiedAt as number) > now) {
    throw Error("云电脑环境核验时间无效");
  }
  const states = raw.platformStates;
  if (!states || typeof states !== "object" || Array.isArray(states)) throw Error("云电脑环境平台状态格式无效");
  const platformStates: Record<string, string> = {};
  for (const [platform, state] of Object.entries(states as Record<string, unknown>)) {
    const validPlatform = cloudPlatforms.has(platform) && (platform === "抖音来客" || (platform === "美团经营宝" && !brand.startsWith("PARTYKING")));
    if (!validPlatform || !["authenticated", "logged_out", "unknown", "scan_required", "permission_denied"].includes(String(state))) {
      throw Error("云电脑环境平台状态不在允许范围");
    }
    platformStates[platform] = String(state);
  }
  const result: CloudEnvironment = {alias, persistentId, brand, verifiedAt: verifiedAt as number, platformStates};
  if (raw.accountAlias !== undefined) result.accountAlias = cleanCloudText(raw.accountAlias, "账号代号", 80);
  if (raw.currentMerchant !== undefined) result.currentMerchant = cleanCloudText(raw.currentMerchant, "当前商户", 120);
  return result;
}

export function parseCloudEnvironments(text: string, now = Date.now()): CloudEnvironment[] {
  if (!text.trim()) return [];
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw Error("云电脑环境清单不是有效 JSON"); }
  if (!Array.isArray(value) || value.length > 30) throw Error("云电脑环境清单需为 30 个以内的数组");
  return value.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("云电脑环境清单格式无效");
    return cloudEnvironmentFromRecord(item as Record<string, unknown>, now);
  });
}

export const advisorCloudBrands = [...cloudStores];

export function cloudDatetimeLocal(ms: number) {
  const d = new Date(ms + 8 * 3_600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const seconds = pad(d.getUTCSeconds());
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${seconds === "00" ? "" : `:${seconds}`}`;
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${time}`;
}

function parseCloudDatetimeLocal(text: string) {
  if (!/^20\d\d-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(text)) return Number.NaN;
  return Date.parse(text + "+08:00");
}

export function advisorCloudStateCounts(rows: ReturnType<typeof advisorCloudRouteRows>) {
  const count = (kind: string) => rows.filter(row => row.kind === kind).length;
  const ready = count("ready"), unregistered = count("unregistered");
  return {
    ready,
    historyIncident: count("history-incident"),
    wrongStore: count("wrong-store"),
    duplicateEnv: count("duplicate-env"),
    envUnverified: count("env-unverified"),
    scanRequired: count("scan-required"),
    loggedOut: count("logged-out"),
    platformUnverified: count("platform-unverified"),
    permission: count("permission"),
    merchantUnverified: count("merchant-unverified"),
    unregistered,
    // 兼容旧汇总口径：除已核/未登记外全部算待处理。
    pending: rows.length - ready - unregistered,
  };
}

export function cloudEnvironmentsFromForm(values: Map<string, string>, now = Date.now()): CloudEnvironment[] {
  const environments: CloudEnvironment[] = [];
  advisorCloudBrands.forEach((brand, index) => {
    const read = (name: string) => values.get(name + index)?.trim() ?? "";
    const filled = ["alias", "persistent", "merchant", "account", "verified", "douyin", "meituan"].some(name => read(name));
    if (!filled) return;
    const verifiedText = read("verified");
    const verifiedAt = parseCloudDatetimeLocal(verifiedText);
    if (!verifiedText || !Number.isFinite(verifiedAt)) throw Error(`请填写${brand}的核验时间`);
    const platformStates: Record<string, string> = {"抖音来客": read("douyin") || "unknown"};
    if (!brand.startsWith("PARTYKING")) platformStates["美团经营宝"] = read("meituan") || "unknown";
    environments.push(cloudEnvironmentFromRecord({
      alias: read("alias"), persistentId: read("persistent"), brand,
      accountAlias: read("account") || undefined, currentMerchant: read("merchant") || undefined, verifiedAt, platformStates,
    }, now));
  });
  return environments;
}

function canonicalCloudEnvironment(env: CloudEnvironment) {
  return {
    alias: env.alias ?? "", persistentId: env.persistentId ?? "", brand: env.brand ?? "",
    accountAlias: env.accountAlias ?? "", verifiedAt: env.verifiedAt ?? 0,
    currentMerchant: env.currentMerchant ?? "",
    platformStates: Object.fromEntries(Object.entries(env.platformStates ?? {}).sort(([a], [b]) => a.localeCompare(b, "zh-CN"))),
  };
}
function canonicalCloudEnvironments(environments: CloudEnvironment[]) {
  return environments.map(canonicalCloudEnvironment)
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), "zh-CN"));
}
function sameCloudEnvironments(a: CloudEnvironment[], b: CloudEnvironment[]) {
  return JSON.stringify(canonicalCloudEnvironments(a)) === JSON.stringify(canonicalCloudEnvironments(b));
}

export function compareCloudPolicyMirror(
  local: CloudEnvironment[] = [],
  backend: {status?: string; updatedAt?: number; environments?: CloudEnvironment[]; frozenRoutes?: string[]} | null | undefined,
  now = Date.now(),
) {
  void now;
  const remote = Array.isArray(backend?.environments) ? backend!.environments! : [];
  if (backend?.status === "invalid") {
    return {status: "backend_invalid" as const, changedBrands: [] as string[], message: "后端云电脑环境清单损坏或版本不符；按保守冻结处理，请重新保存核验"};
  }
  if (!backend || backend.status === "missing" || backend.status === undefined) {
    return local.length
      ? {status: "local_only" as const, changedBrands: [...new Set(local.map(env => env.brand))].sort(), message: "本机有环境镜像，但后端未受理或未保存；按保守冻结处理，请重新保存核验"}
      : {status: "empty" as const, changedBrands: [] as string[], message: "后端与本机均未登记云电脑环境；未登记不等于已隔离"};
  }
  if (sameCloudEnvironments(local, remote)) {
    return {status: "in_sync" as const, changedBrands: [] as string[], message: "后端已受理清单与本机镜像一致"};
  }
  const before = new Map(canonicalCloudEnvironments(local).map(env => [env.persistentId + "\n" + env.alias, env]));
  const after = new Map(canonicalCloudEnvironments(remote).map(env => [env.persistentId + "\n" + env.alias, env]));
  const brands = new Set<string>();
  for (const [key, env] of before) {
    const next = after.get(key);
    if (!next || JSON.stringify(env) !== JSON.stringify(next)) brands.add(env.brand);
  }
  for (const [key, env] of after) {
    const previous = before.get(key);
    if (!previous || JSON.stringify(env) !== JSON.stringify(previous)) brands.add(env.brand);
  }
  return {
    status: (local.length ? "different" : "backend_only") as "different" | "backend_only",
    changedBrands: [...brands].sort(),
    message: "后端已受理清单与本机镜像不一致；以服务端回读核对为准，请人工复核后重新同步，不自动覆盖",
  };
}

export function advisorFrozenNotice(environments: CloudEnvironment[] = [], now = Date.now()) {
  const blocked = advisorRoutes.filter(([store, platform]) => advisorRouteBlocked(store, platform, environments, now));
  if (!blocked.length) return "";
  if (blocked.length === 2 && blocked.every(([store]) => store === "江南公社")) {
    const hasJiangnanEnv = !!selectAdvisorEnvironment("江南公社", environments, now).environment;
    return hasJiangnanEnv
      ? "江南公社真实错店冻结：已登记环境当前商户与目标店不符，两路数值不入账、不外发，空白行仅作冻结留证；无点击解冻入口，走人工复核"
      : "江南公社历史错店待核（旧事故记录，未证实当前错店或封号）：两路数值不入账、不外发，空白行仅作冻结留证，其他店继续；登记本环境官方页核验后再判或解除";
  }
  const labels = blocked.map(([store, platform]) => `${store}·${platform}`).join("、");
  return `${labels} 环境核验未通过：对应数值不入账、不外发，空白行仅作冻结留证；待持久环境核验后解除`;
}
