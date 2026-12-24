import { applyFrameAction, type FrameAction, type FrameState } from "./prism-mobile-frame.js";
import {
  claimMobileDevice,
  mobileCollectSequenceWithLease,
  mobileCollectStage,
  reclaimMobileDevice,
  type DeviceClaimResult,
  type DeviceLease,
} from "./prism-mobile-collect.js";

export const COMPETITOR_BUNDLE_SCHEMA = "huawei-competitor-mobile-v1";
export const COMPETITOR_PLATFORMS = ["点评", "美团", "抖音", "小红书"] as const;
export type CompetitorPlatform = typeof COMPETITOR_PLATFORMS[number];
export type CompetitorSurface = "first-card" | "expanded-branch" | "detail";
export type CompetitorScope = {
  businessDistrict: string;
  category: string;
  benchmark: string;
  branchId: string;
};
export type CompetitorListDetail = {
  consistent: boolean | null;
  listEvidenceRef: string;
  detailEvidenceRef: string;
  discrepancyNote?: string;
};
export type CompetitorRanking = {
  region: string;
  listName: string;
  rank: number | null;
  surface: CompetitorSurface;
};
export type CompetitorInteractions = {
  likes: number | null;
  collections: number | null;
  comments: number | null;
  shares: number | null;
};
export type CompetitorMetrics = {
  heat: number | null;
  starRating: number | null;
  collections: number | null;
  checkIns: number | null;
  reviews: number | null;
  packagePrice: number | null;
  interactions: CompetitorInteractions;
};
export type CompetitorWork = {
  id: string;
  format: "视频" | "图文";
  title: string;
  publishedAt: number | null;
};
export type CompetitorSample = CompetitorScope & {
  platform: CompetitorPlatform;
  operatorSeat: string;
  accessPath: CompetitorAccessPath;
  surface: CompetitorSurface;
  collapsedBranch: boolean;
  listDetail: CompetitorListDetail;
  ranking: CompetitorRanking | null;
  metrics: CompetitorMetrics;
  adMarked: boolean | null;
  work: CompetitorWork | null;
  candidate: boolean;
  capturedAt: number;
  sourceLabel: string;
  observedAt: number;
  evidenceRef: string;
  timeEvidenceRef: string;
  city?: string;
  searchTerm?: string;
};

export type CompetitorSessionEvent =
  | {
      type: "act";
      actionId: string;
      at: number;
      action: string;
      frameVersion: number;
      currentFrameVersion: number;
      pageKind: "public" | "privacy" | "unknown";
      pageId: string;
      connected: boolean;
    }
  | { type: "receipt"; at: number; evidenceRef: string };
export type CompetitorSessionProof = {
  boot: { deviceSerial: string; model: string; seat: string; operatorSeat: string; accessPath: CompetitorAccessPath; at: number };
  attach: { deviceSerial: string; operatorSeat: string; accessPath: CompetitorAccessPath; at: number; controlChannel: string };
  events: CompetitorSessionEvent[];
  terminal?: { at: number; reason: "released" | "user_revoked" | "locked" | "disconnected" | "screen_off" };
};
export type CompetitorAccessPath = "direct-usb" | "usb-relay";
export type CompetitorDeviceProof = {
  deviceId: string;
  serial: string;
  model: string;
  holder: string;
  operatorSeat: string;
  accessPath: CompetitorAccessPath;
  claimedAt: number;
  userRevoked?: boolean;
  /** H04: legacy field kept as an active stop-control request, never as a mere physical panel state. */
  screenOffRequested?: boolean;
  stopControlRequested?: boolean;
  physicalPanelOff?: boolean;
};
export type CompetitorImport = {
  schema: typeof COMPETITOR_BUNDLE_SCHEMA;
  scope: CompetitorScope;
  samples: CompetitorSample[];
  evidenceRefs: string[];
  deviceLabel: string;
  exportedAt: number;
  warnings: string[];
};
export type CompetitorParseResult =
  | { status: "accepted"; import: CompetitorImport }
  | { status: "rejected"; reason: string };

export type CompetitorReview = {
  id: string;
  reviewerSeat: string;
  verdict: "pass" | "fail";
  reviewedAt: number;
  scope: CompetitorScope;
  evidenceRefs: string[];
  sameStoreEvidenceRef: string;
  note?: string;
};
export type CompetitorTopicRow = {
  sampleIndex: number;
  platform: CompetitorPlatform;
  topic: string;
  title: string;
  evidence: string;
  evidenceRef: string;
  reviewedBy: "03";
  adMarked: boolean | null;
  candidate: false;
};
export type CompetitorTopicHandoff = {
  audience: ["01", "04"];
  rows: CompetitorTopicRow[];
};
export type CompetitorReviewResult =
  | { status: "ready_for_topics"; review: CompetitorReview; handoff: CompetitorTopicHandoff }
  | { status: "review_failed"; review: CompetitorReview; reason: string }
  | { status: "rejected"; reason: string };

export const COMPETITOR_READ_ONLY_ACTIONS = [
  "open-public-list",
  "open-public-detail",
  "expand-branch",
  "capture-list",
  "capture-detail",
  "capture-work",
  "capture-time",
] as const;

const rejectedClaim = (reason: string): DeviceClaimResult => ({ status: "rejected", reason });
const clean = (value: string) => value.trim();
const evidenceRef = (value: unknown): value is string =>
  typeof value === "string" && /^[\w][\w.-]{1,63}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const validMs = (value: unknown, now: number): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= now;
const unsafeText = /[\u0000-\u001f\u007f<>\u2028\u2029\u202a-\u202e\u2066-\u2069\ufffd]|https?:|\d{11}|密钥|密码|cookie|token|bearer|secret|api[_ -]?key|sk-[a-z0-9_-]{12}|@/i;
function safeText(value: unknown, field: string, max = 80): string {
  if (typeof value !== "string") throw Error(`${field}缺失`);
  const text = clean(value);
  if (!text || text.length > max || unsafeText.test(text)) throw Error(`${field}不符合脱敏公开页格式`);
  return text;
}
function idText(value: unknown, field: string, max = 64): string {
  const text = safeText(value, field, max);
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(text)) throw Error(`${field}仅允许文字、数字、点、横线和下划线`);
  return text;
}
function localRef(value: unknown, field: string): string {
  if (!evidenceRef(value)) throw Error(`${field}必须是本地证据编号`);
  return value;
}
function optionalRef(value: unknown, field: string): string {
  if (value === undefined || value === null || value === "") return "";
  return localRef(value, field);
}
function nullableInteger(value: unknown, field: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 1_000_000_000_000) {
    throw Error(`${field}须为非负整数，未知留空`);
  }
  return Number(value);
}
function nullableNumber(value: unknown, field: string, max: number): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
    throw Error(`${field}须为 0 至 ${max} 的数字，未知留空`);
  }
  return value;
}
function boolOrNull(value: unknown, field: string): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") throw Error(`${field}须为 true/false，未知留空`);
  return value;
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (object(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function isHuaweiMate50RS(model: string): boolean {
  const normalized = model.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!normalized.includes("mate50rs")) return false;
  const rest = normalized.replace("mate50rs", "");
  return [
    "",
    "huawei",
    "porsche",
    "porschedesign",
    "huaweiporsche",
    "huaweiporschedesign",
    "porschehuawei",
    "porschedesignhuawei",
  ].includes(rest);
}

export type HuaweiCompetitorClaimRequest = {
  deviceId: string;
  serial: string;
  model: string;
  seat: string;
  holder: string;
  operatorSeat: string;
  accessPath: CompetitorAccessPath;
  now: number;
  ttlMs: number;
  connected: boolean;
  locked: boolean;
  userRevoked?: boolean;
  screenOffRequested?: boolean;
  stopControlRequested?: boolean;
  physicalPanelOff?: boolean;
};

export function claimHuaweiMate50RS(
  current: DeviceLease | null,
  request: HuaweiCompetitorClaimRequest,
): DeviceClaimResult {
  if (request.seat !== "05" || request.holder !== "05") return rejectedClaim("仅 05 竞品席可领取该采集设备");
  if (request.operatorSeat !== "05" || request.accessPath !== "direct-usb") {
    return rejectedClaim("USB relay 或他人操作只能记为协助路径，不能冒充 05 自主真机路径");
  }
  if (!isHuaweiMate50RS(request.model || "")) return rejectedClaim("设备不是华为 Mate50 RS，05 不得领取");
  if (request.userRevoked) return rejectedClaim("用户收回后不得领取或继续控制");
  if (request.screenOffRequested || request.stopControlRequested) return rejectedClaim("主动停控已请求，停控停传，不绕过；物理面板灭本身不视为收回");
  return claimMobileDevice(current, {
    deviceId: request.deviceId,
    serial: request.serial,
    holder: request.holder,
    now: request.now,
    ttlMs: request.ttlMs,
    connected: request.connected,
    locked: request.locked,
  });
}

export function reclaimHuaweiCompetitorDevice(
  lease: DeviceLease | null,
  now: number,
  observed: {
    serial: string;
    connected: boolean;
    locked: boolean;
    userRevoked?: boolean;
    screenOffRequested?: boolean;
    stopControlRequested?: boolean;
    physicalPanelOff?: boolean;
  },
): { status: "released" | "held" | "invalid"; reason: string; lease: DeviceLease | null } {
  if (observed.userRevoked) return { status: "invalid", reason: "用户收回后领取失效", lease: null };
  if (observed.screenOffRequested || observed.stopControlRequested) return { status: "invalid", reason: "主动停控已请求，锁屏不绕过，停控停传；物理面板灭不等于收回", lease: null };
  return reclaimMobileDevice(lease, now, observed);
}

function readOnlyAction(target: string): boolean {
  return (COMPETITOR_READ_ONLY_ACTIONS as readonly string[]).includes(target);
}

export function performCompetitorFrameAction(args: {
  lease: DeviceLease | null;
  now: number;
  observed: {
    serial: string;
    connected: boolean;
    locked: boolean;
    userRevoked?: boolean;
    screenOffRequested?: boolean;
    stopControlRequested?: boolean;
    physicalPanelOff?: boolean;
  };
  state: FrameState;
  action: FrameAction;
  returned?: FrameState;
}) {
  const held = reclaimHuaweiCompetitorDevice(args.lease, args.now, args.observed);
  if (held.status !== "held") return { status: "rejected" as const, reason: held.reason, replay: false as const, transmit: false };
  if (args.action.kind === "type" || !readOnlyAction(args.action.target)) {
    return { status: "rejected" as const, reason: "仅限公开页只读采集动作，禁止输入、登录或写操作", replay: false as const, transmit: false };
  }
  return applyFrameAction(args.state, args.action, args.returned);
}

function scopeFrom(raw: unknown): CompetitorScope {
  if (!object(raw)) throw Error("采集范围缺失");
  return {
    businessDistrict: safeText(raw.businessDistrict, "商圈", 48),
    category: safeText(raw.category, "品类", 48),
    benchmark: safeText(raw.benchmark, "标杆", 80),
    branchId: idText(raw.branchId, "分店ID", 64),
  };
}
function sameScope(a: CompetitorScope, b: CompetitorScope): boolean {
  return a.businessDistrict === b.businessDistrict && a.category === b.category &&
    a.benchmark === b.benchmark && a.branchId === b.branchId;
}
export function competitorScopeKey(scope: CompetitorScope): string {
  return [scope.businessDistrict, scope.category, scope.benchmark, scope.branchId].join("/");
}

function sampleEvidenceRefs(sample: CompetitorSample): string[] {
  return [
    sample.evidenceRef,
    sample.timeEvidenceRef,
    sample.listDetail.listEvidenceRef,
    sample.listDetail.detailEvidenceRef,
  ].filter(Boolean);
}
function reviewEvidenceSatisfied(entries: { sample: CompetitorSample }[], review: CompetitorReview): boolean {
  const required = new Set(entries.flatMap(({ sample }) => [sample.evidenceRef, sample.timeEvidenceRef]));
  if ([...required].some((ref) => !review.evidenceRefs.includes(ref))) return false;
  const scopeRefs = new Set(entries.flatMap(({ sample }) => sampleEvidenceRefs(sample)));
  return scopeRefs.has(review.sameStoreEvidenceRef) && review.evidenceRefs.includes(review.sameStoreEvidenceRef);
}

function normalizeMetrics(raw: unknown): CompetitorMetrics {
  const source = object(raw) ? raw : {};
  const interactions = object(source.interactions) ? source.interactions : {};
  return {
    heat: nullableInteger(source.heat, "热度"),
    starRating: nullableNumber(source.starRating, "星级", 5),
    collections: nullableInteger(source.collections, "收藏"),
    checkIns: nullableInteger(source.checkIns, "打卡"),
    reviews: nullableInteger(source.reviews, "评价"),
    packagePrice: nullableNumber(source.packagePrice, "套餐价格", 1_000_000),
    interactions: {
      likes: nullableInteger(interactions.likes, "作品点赞"),
      collections: nullableInteger(interactions.collections, "作品收藏"),
      comments: nullableInteger(interactions.comments, "作品评论"),
      shares: nullableInteger(interactions.shares, "作品分享"),
    },
  };
}
function hasBranchMetrics(metrics: CompetitorMetrics): boolean {
  return [metrics.heat, metrics.starRating, metrics.collections, metrics.checkIns, metrics.reviews, metrics.packagePrice]
    .some((value) => value !== null);
}
function normalizeSurface(value: unknown): CompetitorSurface {
  if (value === "first-card" || value === "expanded-branch" || value === "detail") return value;
  throw Error("样本须标明首卡、展开分店或详情来源");
}
function normalizeSample(raw: unknown, scope: CompetitorScope, operator: {operatorSeat: string; accessPath: CompetitorAccessPath}, receiptRefs: Set<string>, terminalAt: number, sessionStartAt: number, now: number): CompetitorSample {
  if (!object(raw)) throw Error("样本必须是对象");
  const platform = raw.platform;
  if (!(COMPETITOR_PLATFORMS as readonly unknown[]).includes(platform)) throw Error("平台须为点评、美团、抖音或小红书");
  const sampleScope = scopeFrom(raw);
  if (!sameScope(sampleScope, scope)) throw Error("错店或跨范围样本不得混入同一批次");
  const surface = normalizeSurface(raw.surface);
  const collapsedBranch = raw.collapsedBranch === undefined ? false : raw.collapsedBranch;
  if (typeof collapsedBranch !== "boolean") throw Error("折叠分店标记须为布尔值");
  const listRaw = object(raw.listDetail) ? raw.listDetail : {};
  const listDetail: CompetitorListDetail = {
    consistent: typeof listRaw.consistent === "boolean" ? listRaw.consistent : null,
    listEvidenceRef: optionalRef(listRaw.listEvidenceRef, "列表证据"),
    detailEvidenceRef: optionalRef(listRaw.detailEvidenceRef, "详情证据"),
  };
  if (listRaw.discrepancyNote !== undefined && listRaw.discrepancyNote !== null && listRaw.discrepancyNote !== "") {
    listDetail.discrepancyNote = safeText(listRaw.discrepancyNote, "列表详情差异", 120);
  }
  if (listDetail.listEvidenceRef && !receiptRefs.has(listDetail.listEvidenceRef)) throw Error("列表证据不在会话回执中");
  if (listDetail.detailEvidenceRef && !receiptRefs.has(listDetail.detailEvidenceRef)) throw Error("详情证据不在会话回执中");
  let ranking: CompetitorRanking | null = null;
  if (raw.ranking !== undefined && raw.ranking !== null) {
    if (!object(raw.ranking)) throw Error("地区榜格式无效");
    const rankSurface = normalizeSurface(raw.ranking.surface);
    if (rankSurface !== surface) throw Error("榜单来源必须与样本首卡/展开/详情位置一致，不得串榜");
    ranking = {
      region: safeText(raw.ranking.region, "地区榜地区", 48),
      listName: safeText(raw.ranking.listName, "地区榜名", 64),
      rank: nullableInteger(raw.ranking.rank, "地区榜名次"),
      surface: rankSurface,
    };
    if (ranking.rank !== null && ranking.rank < 1) throw Error("地区榜名次须从 1 开始");
  }
  if (surface === "first-card" && collapsedBranch && ranking) {
    throw Error("折叠分店不得套用首卡榜名名次");
  }
  const metrics = normalizeMetrics(raw.metrics);
  if (["点评", "美团"].includes(platform as string) && (ranking || hasBranchMetrics(metrics))) {
    if (listDetail.consistent !== true || !listDetail.listEvidenceRef || !listDetail.detailEvidenceRef) {
      throw Error("点评/美团分支数据须经列表详情一致核对");
    }
  }
  let work: CompetitorWork | null = null;
  if (raw.work !== undefined && raw.work !== null) {
    if (!object(raw.work)) throw Error("作品格式无效");
    const format = raw.work.format === "视频" || raw.work.format === "图文" ? raw.work.format : null;
    if (!format) throw Error("作品类型须为视频或图文");
    work = {
      id: idText(raw.work.id, "作品编号", 64),
      format,
      title: safeText(raw.work.title, "作品标题", 120),
      publishedAt: raw.work.publishedAt === undefined || raw.work.publishedAt === null
        ? null
        : validMs(raw.work.publishedAt, now)
          ? Number(raw.work.publishedAt)
          : (() => { throw Error("作品发布时间无效"); })(),
    };
  }
  if ((raw.operatorSeat !== undefined || raw.operator !== undefined) && operatorSeat(raw.operatorSeat ?? raw.operator) !== operator.operatorSeat) {
    throw Error("样本操作员与会话 05 自主路径不一致");
  }
  if ((raw.accessPath !== undefined || raw.pathKind !== undefined) && accessPath(raw.accessPath ?? raw.pathKind, "样本接入路径") !== operator.accessPath) {
    throw Error("样本 USB 路径与会话 05 自主路径不一致");
  }
  const capturedAt = validMs(raw.capturedAt, now) ? Number(raw.capturedAt) : (() => { throw Error("采集时间无效或在未来"); })();
  const observedAt = validMs(raw.observedAt, now) ? Number(raw.observedAt) : (() => { throw Error("页面观察时间无效"); })();
  if (observedAt > capturedAt) throw Error("页面观察时间不能晚于采集时间");
  if (observedAt < sessionStartAt || capturedAt < sessionStartAt) throw Error("样本时间早于接入会话，不能证明来自本次 05 真机采集");
  if (capturedAt > terminalAt) throw Error("样本采集时间晚于会话终止，断线/收回/锁屏后不得补写");
  const evidence = localRef(raw.evidenceRef, "样本证据");
  const timeEvidence = localRef(raw.timeEvidenceRef, "时间出处证据");
  if (!receiptRefs.has(evidence) || !receiptRefs.has(timeEvidence)) throw Error("样本证据或时间出处不在会话回执中");
  if (work?.publishedAt && work.publishedAt > capturedAt) throw Error("作品发布时间不能晚于采集时间");
  const contentPlatform = platform === "抖音" || platform === "小红书";
  const candidate = contentPlatform && !work;
  return {
    platform: platform as CompetitorPlatform,
    operatorSeat: operator.operatorSeat,
    accessPath: operator.accessPath,
    ...sampleScope,
    surface,
    collapsedBranch,
    listDetail,
    ranking,
    metrics,
    adMarked: boolOrNull(raw.adMarked, "广告标记"),
    work,
    candidate,
    capturedAt,
    sourceLabel: safeText(raw.sourceLabel, "时间出处", 80),
    observedAt,
    evidenceRef: evidence,
    timeEvidenceRef: timeEvidence,
    ...(raw.city === undefined || raw.city === null || raw.city === "" ? {} : { city: safeText(raw.city, "城市", 16) }),
    ...(raw.searchTerm === undefined || raw.searchTerm === null || raw.searchTerm === "" ? {} : { searchTerm: safeText(raw.searchTerm, "搜索词", 32) }),
  };
}

function localReadOnlyChannel(channel: string): boolean {
  const normalized = channel.toLowerCase();
  return /(?:adb|usb|local)/.test(normalized) &&
    !/(?:https?:|remote|relay|stream|full[-_ ]?control|write|login)/.test(normalized);
}

function validateSession(raw: unknown, device: CompetitorDeviceProof, now: number): { receiptRefs: Set<string>; terminalAt: number; sessionStartAt: number; warnings: string[]; operator: {operatorSeat: string; accessPath: CompetitorAccessPath} } {
  if (!object(raw)) throw Error("会话证明缺失");
  const boot = object(raw.boot) ? raw.boot : {};
  const attach = object(raw.attach) ? raw.attach : {};
  const bootInput = {
    deviceSerial: safeText(boot.deviceSerial, "启动设备", 96),
    model: safeText(boot.model, "启动设备型号", 96),
    seat: safeText(boot.seat, "启动席位", 16),
    at: validMs(boot.at, now) ? Number(boot.at) : (() => { throw Error("启动时间无效"); })(),
  };
  const attachInput = {
    deviceSerial: safeText(attach.deviceSerial, "接入设备", 96),
    at: validMs(attach.at, now) ? Number(attach.at) : (() => { throw Error("接入时间无效"); })(),
    controlChannel: safeText(attach.controlChannel, "接入通道", 64),
  };
  if (!localReadOnlyChannel(attachInput.controlChannel)) throw Error("接入通道必须是本机只读控制，拒绝远程流、写控或登录通道");
  const bootPath = operatorProof(boot, "启动证明");
  const attachPath = operatorProof(attach, "接入证明");
  assertAutonomous05Path(bootPath, "启动证明");
  assertAutonomous05Path(attachPath, "接入证明");
  if (bootPath.operatorSeat !== attachPath.operatorSeat || bootPath.accessPath !== attachPath.accessPath) {
    throw Error("启动与接入操作员或 USB 路径不一致，不能证明 05 自主连续控制");
  }
  if (attachInput.at < bootInput.at) throw Error("接入时间早于启动时间，会话顺序无效");
  if (!isHuaweiMate50RS(bootInput.model) || bootInput.model !== device.model) throw Error("会话设备型号不是华为 Mate50 RS");
  if (bootInput.seat !== "05" || bootInput.deviceSerial !== device.serial || attachInput.deviceSerial !== device.serial) {
    throw Error("会话设备、席位或序列号不一致");
  }
  if (device.claimedAt > bootInput.at) throw Error("设备领取时间晚于启动时间，不能证明 05 先领取再采集");
  const bootStage = mobileCollectStage("boot", bootInput);
  const attachStage = mobileCollectStage("attach", attachInput);
  if (bootStage.status !== "ok" || attachStage.status !== "ok") throw Error("启动或接入证明不完整");
  if (!Array.isArray(raw.events) || !raw.events.length) throw Error("会话缺操作事件");
  const actionIds = new Set<string>();
  const receiptRefs = new Set<string>();
  const events: CompetitorSessionEvent[] = raw.events.map((item, index) => {
    if (!object(item)) throw Error(`会话第 ${index + 1} 项无效`);
    const at = validMs(item.at, now) ? Number(item.at) : (() => { throw Error(`会话第 ${index + 1} 项时间无效`); })();
    if (item.type === "receipt") {
      const ref = localRef(item.evidenceRef, "回执证据");
      receiptRefs.add(ref);
      return { type: "receipt", at, evidenceRef: ref };
    }
    if (item.type !== "act") throw Error(`会话第 ${index + 1} 项类型未知`);
    const actionId = idText(item.actionId, "动作编号", 64);
    if (actionIds.has(actionId)) throw Error("同一动作编号重复，禁止重放");
    actionIds.add(actionId);
    const action = safeText(item.action, "页面动作", 64);
    if (!readOnlyAction(action)) throw Error("只允许公开页只读采集动作");
    if (item.pageKind !== "public") throw Error("隐私或未知页面停传");
    if (item.connected !== true) throw Error("断线后不得继续回放动作");
    const frameVersion = Number(item.frameVersion);
    const currentFrameVersion = Number(item.currentFrameVersion);
    if (!Number.isSafeInteger(frameVersion) || frameVersion < 1 || frameVersion !== currentFrameVersion) {
      throw Error("旧帧或帧版本不一致，采集动作拒绝");
    }
    return {
      type: "act",
      actionId,
      at,
      action,
      frameVersion,
      currentFrameVersion,
      pageKind: "public",
      pageId: idText(item.pageId, "页面标识", 64),
      connected: true,
    };
  });
  let previousEventAt = attachInput.at;
  let previousFrameVersion = 0;
  for (const event of events) {
    if (event.at < previousEventAt) throw Error("会话事件时间倒退，顺序无效");
    previousEventAt = event.at;
    if (event.type === "act") {
      if (previousFrameVersion && event.frameVersion <= previousFrameVersion) throw Error("帧版本未前进，旧帧动作拒绝");
      previousFrameVersion = Math.max(previousFrameVersion, event.frameVersion);
    }
  }
  const sequence = mobileCollectSequenceWithLease(
    null,
    now,
    { serial: device.serial, connected: true, locked: false },
    [bootStage, attachStage],
    ...events,
  );
  if (sequence.status !== "ok") throw Error(sequence.reason || "会话顺序无效");
  const terminalRaw = object(raw.terminal) ? raw.terminal : null;
  const terminalReason = terminalRaw?.reason;
  if (!terminalRaw || !["released", "user_revoked", "locked", "disconnected", "screen_off"].includes(String(terminalReason))) {
    throw Error("会话缺终止原因");
  }
  const terminalAt = validMs(terminalRaw.at, now) ? Number(terminalRaw.at) : (() => { throw Error("终止时间无效"); })();
  if (events.some((event) => event.at > terminalAt)) throw Error("终止后仍有设备事件，断线不重放");
  const activeStopControl = device.screenOffRequested === true || device.stopControlRequested === true;
  if (device.userRevoked && terminalReason !== "user_revoked") throw Error("用户收回须作为会话终止原因");
  if (activeStopControl && terminalReason !== "screen_off") throw Error("主动停控诉求须作为会话终止原因");
  if (terminalReason === "user_revoked" && !device.userRevoked) throw Error("会话称用户收回，但设备证明未记录收回");
  if (terminalReason === "screen_off" && !activeStopControl) throw Error("会话称停控终止，但设备证明未记录主动停控诉求；物理面板灭本身不算停控");
  const warnings: string[] = [];
  if (terminalReason !== "released") warnings.push("会话因收回、锁屏、息屏或断线终止，仅采纳终止前证据");
  return { receiptRefs, terminalAt, sessionStartAt: attachInput.at, warnings, operator: attachPath };
}

function accessPath(value: unknown, field = "接入路径"): CompetitorAccessPath {
  if (value === "direct-usb" || value === "usb-relay") return value;
  throw Error(`${field}须明确为 direct-usb 或 usb-relay`);
}
function operatorSeat(value: unknown, field = "操作员席位"): string {
  return safeText(value, field, 16);
}
function operatorProof(raw: Record<string, unknown>, field: string) {
  if (raw.operatorSeat === undefined && raw.operator === undefined) throw Error(`${field}缺操作员席位`);
  if (raw.accessPath === undefined && raw.pathKind === undefined) throw Error(`${field}缺 USB 接入路径`);
  return {
    operatorSeat: operatorSeat(raw.operatorSeat ?? raw.operator),
    accessPath: accessPath(raw.accessPath ?? raw.pathKind, `${field}接入路径`),
  };
}
function assertAutonomous05Path(proof: {operatorSeat: string; accessPath: CompetitorAccessPath}, field: string) {
  if (proof.operatorSeat !== "05" || proof.accessPath !== "direct-usb") {
    throw Error(`${field}显示 USB relay 或他人操作，不能作为 05 自主真机路径`);
  }
}

function normalizeDevice(raw: unknown, now: number): CompetitorDeviceProof {
  if (!object(raw)) throw Error("设备证明缺失");
  const device: CompetitorDeviceProof = {
    deviceId: idText(raw.deviceId, "设备标识", 96),
    serial: safeText(raw.serial, "设备序列号", 96),
    model: safeText(raw.model, "设备型号", 96),
    holder: safeText(raw.holder, "领取人", 16),
    operatorSeat: operatorSeat(raw.operatorSeat ?? raw.operator),
    accessPath: accessPath(raw.accessPath ?? raw.pathKind, "设备接入路径"),
    claimedAt: validMs(raw.claimedAt, now) ? Number(raw.claimedAt) : (() => { throw Error("领取时间无效"); })(),
    userRevoked: raw.userRevoked === true,
    screenOffRequested: raw.screenOffRequested === true,
    stopControlRequested: raw.stopControlRequested === true,
    physicalPanelOff: raw.physicalPanelOff === true,
  };
  if (!isHuaweiMate50RS(device.model)) throw Error("设备不是华为 Mate50 RS");
  if (device.holder !== "05") throw Error("设备领取人必须是 05");
  if (typeof raw.relayOperatorSeat === "string" && raw.relayOperatorSeat.trim()) {
    throw Error("USB relay 操作员必须如实区分，不能并入 05 自主样本");
  }
  assertAutonomous05Path(device, "设备证明");
  return device;
}

export function parseCompetitorBundle(text: string, now = Date.now()): CompetitorParseResult {
  try {
    if (text.length > 500_000) throw Error("样本包超过 500 KB");
    const raw: unknown = JSON.parse(text);
    if (!object(raw)) throw Error("样本包必须是 JSON 对象");
    if (raw.schema !== COMPETITOR_BUNDLE_SCHEMA) throw Error("样本包 schema 不符");
    if (raw.collectorSeat !== "05") throw Error("样本包采集席必须是 05");
    const exportedAt = validMs(raw.exportedAt, now) ? Number(raw.exportedAt) : (() => { throw Error("导出时间无效或在未来"); })();
    const device = normalizeDevice(raw.device, now);
    const scope = scopeFrom(raw.scope);
    const session = validateSession(raw.session, device, now);
    if (!Array.isArray(raw.samples) || !raw.samples.length || raw.samples.length > 200) throw Error("样本须为 1 至 200 条");
    if (session.terminalAt > exportedAt) throw Error("会话终止时间晚于导出时间，样本包证明不完整");
    const samples = raw.samples.map((item) => normalizeSample(item, scope, session.operator, session.receiptRefs, session.terminalAt, session.sessionStartAt, now));
    if (samples.some((sample) => sample.capturedAt > exportedAt)) throw Error("样本采集时间晚于导出时间");
    const evidenceRefs = [...new Set(samples.flatMap((sample) => [sample.evidenceRef, sample.timeEvidenceRef]))];
    return {
      status: "accepted",
      import: {
        schema: COMPETITOR_BUNDLE_SCHEMA,
        scope,
        samples,
        evidenceRefs,
        deviceLabel: `05 · ${device.model} · ${device.deviceId} · 操作员${device.operatorSeat} · ${device.accessPath}`,
        exportedAt,
        warnings: session.warnings,
      },
    };
  } catch (error) {
    return { status: "rejected", reason: error instanceof Error ? error.message : "样本包无效" };
  }
}

export function competitorSampleKey(sample: CompetitorSample): string {
  return [
    sample.platform,
    sample.branchId,
    sample.work?.id || "branch",
    sample.surface,
    sample.collapsedBranch ? "collapsed" : "visible",
    sample.evidenceRef,
  ].join("/");
}

export function admitCompetitorSamples(existing: CompetitorSample[], incoming: CompetitorSample[]) {
  const rows = [...existing];
  const added: CompetitorSample[] = [];
  const quarantined: { row: CompetitorSample; reason: string }[] = [];
  let replayed = 0;
  for (const row of incoming) {
    const key = competitorSampleKey(row);
    const prior = rows.find((item) => competitorSampleKey(item) === key);
    if (!prior) {
      rows.push(row);
      added.push(row);
      continue;
    }
    if (stable(prior) === stable(row)) replayed += 1;
    else quarantined.push({ row, reason: "同一证据编号内容冲突，保留原样本" });
  }
  return { rows, added, quarantined, replayed };
}

const show = (value: number | null) => value === null ? "—" : String(value);
const surfaceName = (surface: CompetitorSurface) =>
  surface === "first-card" ? "首卡" : surface === "expanded-branch" ? "展开分店" : "详情页";
export function describeCompetitorSample(sample: CompetitorSample): string {
  const rank = sample.ranking
    ? `${sample.ranking.region}${sample.ranking.listName}第 ${show(sample.ranking.rank)} 名（${surfaceName(sample.ranking.surface)}）`
    : "地区榜留空";
  const metrics = [
    `热度 ${show(sample.metrics.heat)}`,
    `星级 ${show(sample.metrics.starRating)}`,
    `收藏 ${show(sample.metrics.collections)}`,
    `打卡 ${show(sample.metrics.checkIns)}`,
    `评价 ${show(sample.metrics.reviews)}`,
    `套餐价格 ${show(sample.metrics.packagePrice)}`,
    `作品互动 赞${show(sample.metrics.interactions.likes)}/藏${show(sample.metrics.interactions.collections)}/评${show(sample.metrics.interactions.comments)}/享${show(sample.metrics.interactions.shares)}`,
  ].join("，");
  const listCheck = sample.listDetail.consistent === null
    ? "列表详情核对留空"
    : sample.listDetail.consistent
      ? "列表详情核对一致"
      : `列表详情核对不一致${sample.listDetail.discrepancyNote ? ` · ${sample.listDetail.discrepancyNote}` : ""}`;
  const workText = sample.work
    ? `作品 ${sample.work.format} #${sample.work.id} · 发布 ${sample.work.publishedAt === null ? "—" : new Date(sample.work.publishedAt).toISOString()}`
    : sample.candidate ? "作品编号留空 · 候选" : "作品留空";
  const ad = sample.adMarked === null ? "未知" : sample.adMarked ? "是" : "否";
  const time = new Date(sample.capturedAt).toISOString();
  return [
    `${sample.platform} · ${sample.businessDistrict}/${sample.category}/${sample.benchmark} · 分店 ${sample.branchId} · 路径 ${sample.operatorSeat}/${sample.accessPath}`,
    `城市 ${sample.city || sample.ranking?.region || "留空"} · 搜索词 ${sample.searchTerm || "留空"}`,
    `${surfaceName(sample.surface)}${sample.collapsedBranch ? " · 折叠分店" : ""} · ${rank} · ${listCheck}`,
    workText,
    metrics,
    `广告标记 ${ad}`,
    `时间 ${time} · 出处 ${sample.sourceLabel} · 证据 ${sample.evidenceRef}/${sample.timeEvidenceRef}`,
  ].join("；");
}

export function competitorReviewedPass(sample: CompetitorSample, reviews: CompetitorReview[]): boolean {
  return reviews.some((review) =>
    review.reviewerSeat === "03" && review.verdict === "pass" &&
    sameScope(sample, review.scope) &&
    review.reviewedAt >= sample.capturedAt &&
    review.evidenceRefs.includes(sample.evidenceRef) &&
    review.evidenceRefs.includes(sample.timeEvidenceRef));
}

export function competitorHandoffEvidence(sample: CompetitorSample, review: CompetitorReview): string {
  const city = sample.city || sample.ranking?.region || "留空";
  const search = sample.searchTerm || "留空";
  const audience = `${sample.businessDistrict}检索「${sample.searchTerm || sample.category}」的到店比较人群`;
  const falsify = [
    "若次日同城同商圈同榜同店名次回到原位，则本次升降不成立",
    "若仅单日热度升高，不得判为热点",
    sample.metrics.packagePrice == null ? "缺价不得推断套餐优势" : "若公开套餐价回落到对照日，则价格机会不成立",
    "缺原件或 03 未通过则整条机会作废",
  ].join("；");
  return [
    describeCompetitorSample(sample),
    `时间 ${new Date(sample.capturedAt).toISOString()}`,
    `城市 ${city}`,
    `商圈 ${sample.businessDistrict}`,
    `分店 ${sample.branchId}`,
    `平台 ${sample.platform}`,
    `搜索词 ${search}`,
    `样本来源 ${sample.sourceLabel}`,
    `原件 ${sample.evidenceRef}/${sample.timeEvidenceRef}`,
    `适用人群 ${audience}`,
    `可反证 ${falsify}`,
    `03复核 ${review.id}${review.note ? ` · ${review.note}` : ""}`,
  ].join(" · ");
}

function normalizeReview(raw: unknown, now: number): CompetitorReview {
  if (!object(raw)) throw Error("复核必须是 JSON 对象");
  const evidence = Array.isArray(raw.evidenceRefs) ? raw.evidenceRefs.map((item) => localRef(item, "复核证据")) : [];
  if (!evidence.length) throw Error("复核证据缺失");
  return {
    id: idText(raw.id, "复核编号", 64),
    reviewerSeat: safeText(raw.reviewerSeat, "复核席", 16),
    verdict: raw.verdict === "pass" || raw.verdict === "fail" ? raw.verdict : (() => { throw Error("复核结论须为 pass 或 fail"); })(),
    reviewedAt: validMs(raw.reviewedAt, now) ? Number(raw.reviewedAt) : (() => { throw Error("复核时间无效或在未来"); })(),
    scope: scopeFrom(raw.scope),
    evidenceRefs: [...new Set(evidence)],
    sameStoreEvidenceRef: localRef(raw.sameStoreEvidenceRef, "同店复核证据"),
    ...(raw.note === undefined || raw.note === null || raw.note === "" ? {} : { note: safeText(raw.note, "复核说明", 160) }),
  };
}
function topicRow(sample: CompetitorSample, sampleIndex: number, review: CompetitorReview): CompetitorTopicRow {
  return {
    sampleIndex,
    platform: sample.platform,
    topic: `${sample.businessDistrict} · ${sample.category} · ${sample.benchmark}`,
    title: `${sample.benchmark} ${sample.platform} 竞品观察`,
    evidence: competitorHandoffEvidence(sample, review),
    evidenceRef: sample.evidenceRef,
    reviewedBy: "03",
    adMarked: sample.adMarked,
    candidate: false,
  };
}
function buildHandoff(entries: { sample: CompetitorSample; sampleIndex: number }[], review: CompetitorReview): CompetitorTopicHandoff {
  const rows = entries.flatMap(({ sample, sampleIndex }) =>
    sample.candidate || !sameScope(sample, review.scope) ? [] : [topicRow(sample, sampleIndex, review)]);
  return { audience: ["01", "04"], rows };
}

export function reviewCompetitorSamples(samples: CompetitorSample[], rawReview: unknown, now = Date.now()): CompetitorReviewResult {
  try {
    if (!samples.length) throw Error("没有可复核样本");
    const review = normalizeReview(rawReview, now);
    if (review.reviewerSeat !== "03") throw Error("仅 03 独立复核可放行竞品选题");
    const scopedEntries = samples.flatMap((sample, sampleIndex) =>
      sameScope(sample, review.scope) ? [{ sample, sampleIndex }] : []);
    if (!scopedEntries.length) throw Error("复核范围与样本同店范围不一致");
    const scopedSamples = scopedEntries.map((entry) => entry.sample);
    if (!reviewEvidenceSatisfied(scopedEntries, review)) throw Error("复核证据未覆盖全部样本、时间出处和同店本地证据");
    const latestCapture = Math.max(...scopedSamples.map((sample) => sample.capturedAt));
    if (review.reviewedAt < latestCapture) throw Error("复核时间早于样本采集时间");
    if (review.verdict === "fail") return { status: "review_failed", review, reason: "03复核未通过，不得交接选题" };
    const handoff = buildHandoff(scopedEntries, review);
    if (!handoff.rows.length) throw Error("正式样本为空，候选或未核样本不得交接");
    return { status: "ready_for_topics", review, handoff };
  } catch (error) {
    return { status: "rejected", reason: error instanceof Error ? error.message : "复核无效" };
  }
}

export function competitorTopicHandoff(samples: CompetitorSample[], reviews: CompetitorReview[]): CompetitorTopicHandoff {
  const rows: CompetitorTopicRow[] = [];
  const scopes = new Map<string, CompetitorScope>();
  for (const sample of samples) scopes.set(competitorScopeKey(sample), sample);
  for (const scope of scopes.values()) {
    const scopedReviews = reviews
      .filter((review) => sameScope(review.scope, scope))
      .sort((a, b) => b.reviewedAt - a.reviewedAt);
    const latest = scopedReviews[0];
    if (!latest || latest.verdict !== "pass" || latest.reviewerSeat !== "03") continue;
    const entries = samples.flatMap((sample, sampleIndex) =>
      sameScope(sample, scope) && sample.capturedAt <= latest.reviewedAt ? [{ sample, sampleIndex }] : []);
    if (!entries.length || !reviewEvidenceSatisfied(entries, latest)) continue;
    rows.push(...buildHandoff(entries, latest).rows);
  }
  return { audience: ["01", "04"], rows: rows.filter((row) => row.sampleIndex >= 0) };
}
