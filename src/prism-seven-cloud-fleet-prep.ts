// R76-DEPLOY-1026 additive offline fleet preparation gate.
// This module evaluates supplied read-only evidence only. It never opens SSH,
// never probes a host, never mutates routing, and never marks acceptance rows passed.

export const CLOUD_NODE_IDS = Object.freeze(["01", "02", "03", "04", "05", "10", "11"] as const);
export const STORE_MACHINE_NODE_ID = "windows";
export const FLEET_NODE_IDS = Object.freeze([...CLOUD_NODE_IDS, STORE_MACHINE_NODE_ID] as const);
export type CloudNodeId = typeof CLOUD_NODE_IDS[number];
export type FleetNodeId = typeof FLEET_NODE_IDS[number];
export type DestinationId = "domestic" | "overseas";
export type ObservedEgress = "vultr" | "five-store" | "direct" | "unknown";

export const DESTINATION_IDS = Object.freeze(["domestic", "overseas"] as const);
export const DESTINATION_EXPECTED_EGRESS: Record<DestinationId, "five-store" | "vultr"> = Object.freeze({
  domestic: "five-store",
  overseas: "vultr",
});
export const DEFAULT_EGRESS_EVIDENCE_MAX_AGE_MS = 5 * 60_000;

type JsonObject = Record<string, unknown>;

export type FleetDestinationProbe = {
  destination: DestinationId;
  expectedEgress: "five-store" | "vultr";
  observedEgress: ObservedEgress;
  evidenceId: string;
  observedAt: number;
  usedDirect: boolean;
  managementIndependent: boolean;
};

export type FleetReadonlyNode = {
  nodeId: FleetNodeId;
  alias: string;
  role: "cloud" | "store-machine";
  management: {
    kind: "ssh-independent";
    reachable: boolean;
    identity: string;
    independentFromBusiness: boolean;
  };
  process: {
    appId: string;
    processName: string;
    serviceUnit: string;
    running: boolean;
    pidEvidence?: string;
  };
  artifact: {
    artifactId: string;
    version: string;
    sha256: string;
    sourceKind: string;
    sourceRef: string;
    signatureState: "signed-valid" | "signed-unverified" | "unsigned";
    installable: boolean;
  };
  resources: {diskFreeBytes: number};
  backup: {
    capable: boolean;
    restoreCapable: boolean;
    rollbackVersion: string;
    rollbackSha256: string;
  };
  inFlightWrites: number;
  destinations: Record<DestinationId, FleetDestinationProbe>;
};

export type FleetReadonlyInventory = {
  schema: "prism-fleet-readonly-v1";
  capturedAt: number;
  nodes: FleetReadonlyNode[];
};

export type DeploymentArtifactEvidence = {
  artifactId: string;
  version: string;
  sha256: string;
  sourceKind: string;
  sourceRef: string;
  signatureState: "signed-valid" | "signed-unverified" | "unsigned";
  installable: boolean;
};

export type ValidationResult<T> = {
  ok: boolean;
  value?: T;
  reasons: string[];
  warnings: string[];
};

const CLOUD_SET = new Set<string>(CLOUD_NODE_IDS);
const FLEET_SET = new Set<string>(FLEET_NODE_IDS);
const DESTINATION_SET = new Set<string>(DESTINATION_IDS);
const OBSERVED_EGRESS_SET = new Set<string>(["vultr", "five-store", "direct", "unknown"]);
const SIGNATURE_STATES = new Set<string>(["signed-valid", "signed-unverified", "unsigned"]);
const SECRET_VALUE_PATTERN = /(BEGIN [A-Z ]*PRIVATE KEY|password\s*=|passwd\s*=|token\s*=|secret\s*=|口令|密码|凭据)/i;
const PLACEHOLDER_PATTERN = /(^|\b)(ref:|placeholder\b|占位)/i;
const ROUTE_MUTATION_PATTERN = /(\bnetsh\b|\biptables\b|\bpfctl\b|\bip\s+route\b|\broute\s+(add|delete|change)\b|default[\s_-]?route|default[\s_-]?gateway|set[\s_-]?default[\s_-]?route|整机路由)/i;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function sha256Ok(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function safeRequiredString(value: unknown): value is string {
  const clean = text(value);
  return clean !== "" && !SECRET_VALUE_PATTERN.test(clean) && !PLACEHOLDER_PATTERN.test(clean);
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      out.push(key);
      collectStrings(item, out);
    }
  }
  return out;
}

function hasRouteMutationDirective(value: unknown): boolean {
  return collectStrings(value).some(item => ROUTE_MUTATION_PATTERN.test(item));
}

function nodeLabel(nodeId: FleetNodeId): string {
  return nodeId === STORE_MACHINE_NODE_ID ? "五店机" : `云${nodeId}`;
}

function destinationLabel(destination: DestinationId): string {
  return destination === "domestic" ? "境内目的地" : "境外目的地";
}

function validateDestinationProbe(
  nodeId: FleetNodeId,
  destination: DestinationId,
  value: unknown,
  now: number,
  maxEvidenceAgeMs: number,
  reasons: string[],
): void {
  const label = `${nodeLabel(nodeId)} ${destinationLabel(destination)}`;
  if (!isObject(value)) {
    reasons.push(`${label} 缺少独立出口证据`);
    return;
  }
  const expected = DESTINATION_EXPECTED_EGRESS[destination];
  if (value.destination !== destination) reasons.push(`${label} 目的地标识错配`);
  if (value.expectedEgress !== expected) reasons.push(`${label} 期望出口必须是 ${expected}`);
  if (!OBSERVED_EGRESS_SET.has(String(value.observedEgress))) {
    reasons.push(`${label} 出口未知或格式无效`);
  } else if (value.observedEgress !== expected) {
    reasons.push(`${label} 出口错配: ${String(value.observedEgress)}，应为 ${expected}`);
  }
  if (value.usedDirect === true || value.observedEgress === "direct") reasons.push(`${label} 检测到直连，禁止静默回落`);
  if (!safeRequiredString(value.evidenceId)) reasons.push(`${label} 缺少可审计证据编号`);
  if (!finiteNumber(value.observedAt)) {
    reasons.push(`${label} 缺少证据时间`);
  } else {
    if (value.observedAt > now + 5_000) reasons.push(`${label} 出口证据时间在未来`);
    if (now - value.observedAt > maxEvidenceAgeMs) reasons.push(`${label} 出口证据过期`);
  }
  if (value.managementIndependent !== true) reasons.push(`${label} 管理通道独立性未确认`);
}

function validateArtifactEvidence(value: unknown, label: string, reasons: string[]): void {
  if (!isObject(value)) {
    reasons.push(`${label} 制品证据必须是对象`);
    return;
  }
  if (!safeRequiredString(value.artifactId)) reasons.push(`${label} 缺少制品标识`);
  if (!safeRequiredString(value.version)) reasons.push(`${label} 缺少制品版本`);
  if (!sha256Ok(value.sha256)) reasons.push(`${label} 制品 sha256 摘要缺失或格式无效`);
  if (!safeRequiredString(value.sourceKind)) reasons.push(`${label} 缺少制品来源类型`);
  if (!safeRequiredString(value.sourceRef)) reasons.push(`${label} 缺少制品来源证据`);
  if (!SIGNATURE_STATES.has(String(value.signatureState))) {
    reasons.push(`${label} 签名状态缺失或无效`);
  } else if (value.signatureState !== "signed-valid") {
    reasons.push(`${label} 签名不可用或未验证，不能计为可安装制品`);
  }
  if (value.installable !== true) reasons.push(`${label} 未签名或不可安装制品不得进入部署门槛`);
  if (value.signatureState !== "signed-valid" && value.installable === true) {
    reasons.push(`${label} 签名无效却声称可安装`);
  }
}

export function validateDeploymentArtifactEvidence(value: unknown): ValidationResult<DeploymentArtifactEvidence> {
  const reasons: string[] = [];
  validateArtifactEvidence(value, "目标部署制品", reasons);
  if (reasons.length) return {ok: false, reasons, warnings: []};
  return {ok: true, value: value as DeploymentArtifactEvidence, reasons: [], warnings: []};
}

export function validateFleetReadonlyInventory(
  value: unknown,
  options: {now?: number; maxEvidenceAgeMs?: number} = {},
): ValidationResult<FleetReadonlyInventory> {
  const now = options.now ?? Date.now();
  const maxEvidenceAgeMs = options.maxEvidenceAgeMs ?? DEFAULT_EGRESS_EVIDENCE_MAX_AGE_MS;
  const reasons: string[] = [];
  const warnings: string[] = [];
  if (!isObject(value)) {
    return {ok: false, reasons: ["八机只读清单必须是对象"], warnings};
  }
  if (value.schema !== "prism-fleet-readonly-v1") reasons.push("八机只读清单 schema 必须是 prism-fleet-readonly-v1");
  if (!finiteNumber(value.capturedAt)) reasons.push("八机只读清单缺少采集时间");
  else {
    if (value.capturedAt > now + 5_000) reasons.push("八机只读清单采集时间在未来");
    if (now - value.capturedAt > maxEvidenceAgeMs) reasons.push("八机只读清单采集时间过期");
  }
  if (!Array.isArray(value.nodes)) {
    reasons.push("八机只读清单缺少 nodes 数组");
    return {ok: false, reasons, warnings};
  }
  if (hasRouteMutationDirective(value)) reasons.push("清单含整机路由变更指令，禁止全机改路由");

  const byId = new Map<string, JsonObject>();
  for (const raw of value.nodes) {
    if (!isObject(raw)) {
      reasons.push("八机只读清单含非对象节点");
      continue;
    }
    const id = text(raw.nodeId);
    if (!FLEET_SET.has(id)) {
      reasons.push(`未知机器 ${id || "空"} 不在八机识别范围`);
      continue;
    }
    if (byId.has(id)) reasons.push(`机器 ${id} 在只读清单中重复`);
    else byId.set(id, raw);
  }
  for (const id of FLEET_NODE_IDS) {
    if (!byId.has(id)) reasons.push(`八机只读清单缺 ${nodeLabel(id)}（${id}）`);
  }

  for (const id of FLEET_NODE_IDS) {
    const node = byId.get(id);
    if (!node) continue;
    const label = nodeLabel(id);
    const expectedRole = id === STORE_MACHINE_NODE_ID ? "store-machine" : "cloud";
    if (node.role !== expectedRole) reasons.push(`${label} 角色错配，应为 ${expectedRole}`);
    if (!safeRequiredString(node.alias)) reasons.push(`${label} 缺少脱敏别名`);

    if (!isObject(node.management)) {
      reasons.push(`${label} 缺少管理通道证据`);
    } else {
      if (node.management.kind !== "ssh-independent") reasons.push(`${label} 管理通道必须是独立 SSH 适配`);
      if (node.management.reachable !== true) reasons.push(`${label} 管理通道只读证据不可达`);
      if (!safeRequiredString(node.management.identity)) reasons.push(`${label} 缺少管理身份证据`);
      if (node.management.independentFromBusiness !== true) reasons.push(`${label} 管理通道必须与业务出口独立`);
    }

    if (!isObject(node.process)) {
      reasons.push(`${label} 缺少真实业务进程身份`);
    } else {
      if (!safeRequiredString(node.process.appId)) reasons.push(`${label} 缺少业务应用标识`);
      if (!safeRequiredString(node.process.processName)) reasons.push(`${label} 缺少真实进程名`);
      if (!safeRequiredString(node.process.serviceUnit)) reasons.push(`${label} 缺少服务单元或启动身份`);
      if (typeof node.process.running !== "boolean") reasons.push(`${label} 缺少进程运行状态`);
      if (node.process.running === true && !safeRequiredString(node.process.pidEvidence)) reasons.push(`${label} 缺少独立 PID/进程证据`);
    }

    validateArtifactEvidence(node.artifact, `${label} 当前制品`, reasons);

    if (!isObject(node.resources) || !finiteNumber(node.resources.diskFreeBytes) || node.resources.diskFreeBytes <= 0) {
      reasons.push(`${label} 缺少可用磁盘只读证据`);
    }
    if (!isObject(node.backup)) {
      reasons.push(`${label} 缺少备份/恢复能力证据`);
    } else {
      if (node.backup.capable !== true) reasons.push(`${label} 备份能力未确认`);
      if (node.backup.restoreCapable !== true) reasons.push(`${label} 恢复/回滚能力未确认`);
      if (!safeRequiredString(node.backup.rollbackVersion)) reasons.push(`${label} 缺少可回退版本`);
      if (!sha256Ok(node.backup.rollbackSha256)) reasons.push(`${label} 可回退制品 sha256 摘要缺失或格式无效`);
    }
    if (node.inFlightWrites !== 0) reasons.push(`${label} 存在在途写或未核销写冲突`);

    if (!isObject(node.destinations)) {
      reasons.push(`${label} 缺少境内外两路目的地探针`);
    } else {
      const keys = Object.keys(node.destinations);
      for (const key of keys) {
        if (!DESTINATION_SET.has(key)) reasons.push(`${label} 未知目的地 ${key}`);
      }
      for (const destination of DESTINATION_IDS) {
        validateDestinationProbe(id, destination, node.destinations[destination], now, maxEvidenceAgeMs, reasons);
      }
    }
  }

  if (reasons.length) return {ok: false, reasons, warnings};
  return {ok: true, value: value as FleetReadonlyInventory, reasons: [], warnings};
}

export type GrayRolloutStep = {
  stage: number;
  action: "readonly-precheck" | "backup" | "canary" | "batch" | "final-health-readback" | "failure-recovery";
  nodes: FleetNodeId[];
  mutatesApp: boolean;
  usesManagementWrite: boolean;
  healthReadbackRequired: boolean;
  rollbackOnFailure: boolean;
  conditional?: boolean;
  note: string;
};

export function buildGrayRolloutPlan(): GrayRolloutStep[] {
  const clouds = [...CLOUD_NODE_IDS] as FleetNodeId[];
  return [
    {
      stage: 1,
      action: "readonly-precheck",
      nodes: [...FLEET_NODE_IDS],
      mutatesApp: false,
      usesManagementWrite: false,
      healthReadbackRequired: true,
      rollbackOnFailure: false,
      note: "八机身份、版本哈希、真实进程、备份恢复、境内外两路出口和执行权互斥只读核验",
    },
    {
      stage: 2,
      action: "backup",
      nodes: clouds,
      mutatesApp: false,
      usesManagementWrite: true,
      healthReadbackRequired: true,
      rollbackOnFailure: false,
      note: "逐台持久化备份并回读校验；备份失败不得进入灰度",
    },
    {
      stage: 3,
      action: "canary",
      nodes: ["01"],
      mutatesApp: true,
      usesManagementWrite: true,
      healthReadbackRequired: true,
      rollbackOnFailure: true,
      note: "首台灰度；版本哈希、进程、境内外两路目的地和回执全部通过后才开始扩面",
    },
    {
      stage: 4,
      action: "batch",
      nodes: ["02", "03"],
      mutatesApp: true,
      usesManagementWrite: true,
      healthReadbackRequired: true,
      rollbackOnFailure: true,
      note: "境内第二批；任何错店、假成功、直连或不能回退即停止",
    },
    {
      stage: 5,
      action: "batch",
      nodes: ["04", "05"],
      mutatesApp: true,
      usesManagementWrite: true,
      healthReadbackRequired: true,
      rollbackOnFailure: true,
      note: "境内第三批；每批后独立健康回读",
    },
    {
      stage: 6,
      action: "batch",
      nodes: ["10", "11"],
      mutatesApp: true,
      usesManagementWrite: true,
      healthReadbackRequired: true,
      rollbackOnFailure: true,
      note: "境外批；境外目的地必须走既有 Vultr，境内目的地仍须对照五店机",
    },
    {
      stage: 7,
      action: "final-health-readback",
      nodes: [...FLEET_NODE_IDS],
      mutatesApp: false,
      usesManagementWrite: false,
      healthReadbackRequired: true,
      rollbackOnFailure: false,
      note: "八机最终健康回读；失败进入恢复，不得以最后一次成功缓存替代",
    },
    {
      stage: 8,
      action: "failure-recovery",
      nodes: clouds,
      mutatesApp: true,
      usesManagementWrite: true,
      healthReadbackRequired: true,
      rollbackOnFailure: true,
      conditional: true,
      note: "仅失败时执行：逆序恢复备份、回读版本/进程/出口，无法恢复即停止扩面并保留管理通道",
    },
  ];
}

export type AcceptancePrepRow = {
  id: string;
  machine: string;
  scope: string;
  status: "未测";
  evidenceRequired: true;
};

function deploymentRows(): AcceptancePrepRow[] {
  return ([STORE_MACHINE_NODE_ID, ...CLOUD_NODE_IDS] as FleetNodeId[]).flatMap(nodeId => deploymentRowsForNode(nodeId));
}

function packageRows(): AcceptancePrepRow[] {
  const scopes = ["核安装包", "隔离干净安装", "旧版升级", "运行身份", "首次真实操作", "退出重启", "回退演练"];
  const rows: AcceptancePrepRow[] = [];
  for (const machine of ["Mac", "Win", "iOS"]) {
    for (const [index, scope] of scopes.entries()) {
      rows.push({id: `${machine}-${index + 1}`, machine, scope, status: "未测", evidenceRequired: true});
    }
  }
  return rows;
}

function regressionRows(): AcceptancePrepRow[] {
  const entries: Array<[string, string]> = [
    ["A00", "冻结输入基线"], ["A01", "群聊路由意图"], ["A02", "设备可见不等于授权"], ["A03", "单聊统一决策"], ["A04", "WebView 主机更新"],
    ["A05", "执行端材料边界"], ["A06", "最终传输正文"], ["A07", "纯文本能力边界"], ["A08", "成员与目标解析"], ["A09", "引用与继续绑定"],
    ["B01", "执行终态消费"], ["B02", "回执代次绑定"], ["B03", "统一审批待办"], ["B04", "分段时间统计"], ["B05", "审批范围绑定"], ["B06", "重启与未知写去重"],
    ["C01", "状态同步投影"], ["C02", "版本冲突与取消"], ["C03", "执行端互斥"], ["C04", "既有授权路径"],
    ["D01", "十路调度库存"], ["D02", "报表时间口径"], ["D03", "超时补采隔离"], ["D04", "评价模板与核销"],
    ["E01", "设备领取收回"], ["E02", "画面版本动作"], ["E03", "弹窗类别识别"], ["E04", "云机就绪条件"],
  ];
  return entries.map(([id, scope]) => ({id, machine: "原任务回归", scope, status: "未测", evidenceRequired: true}));
}

function windowRowsForCloud(nodeId: CloudNodeId): AcceptancePrepRow[] {
  const rows: AcceptancePrepRow[] = [];
  for (let index = 1; index <= 5; index += 1) {
    rows.push({id: `W${nodeId}-${index}`, machine: `云${nodeId} 桌面${index}`, scope: "逐窗验证实际 Chrome", status: "未测", evidenceRequired: true});
  }
  return rows;
}

function deploymentRowsForNode(nodeId: FleetNodeId): AcceptancePrepRow[] {
  const scopes = ["部署前", "安装启动", "境外出口", "境内出口", "故障隔离", "重启恢复", "交班回退"];
  const machine = nodeLabel(nodeId);
  const prefix = nodeId === STORE_MACHINE_NODE_ID ? "N五店机" : `N${nodeId}`;
  return scopes.map((scope, index) => ({id: `${prefix}-${index + 1}`, machine, scope, status: "未测", evidenceRequired: true}));
}

function machineAcceptanceRows(): AcceptancePrepRow[] {
  const rows = deploymentRowsForNode(STORE_MACHINE_NODE_ID);
  for (const nodeId of CLOUD_NODE_IDS) {
    rows.push(...deploymentRowsForNode(nodeId), ...windowRowsForCloud(nodeId));
  }
  return rows;
}

function businessWindowRows(): AcceptancePrepRow[] {
  const stores: Array<[string, string, string[]]> = [
    ["S1", "苏杭汇", ["来客", "经营宝"]],
    ["S2", "江南公社", ["来客", "经营宝"]],
    ["S3", "海屿季", ["来客", "经营宝"]],
    ["S4", "芝小官", ["来客", "经营宝"]],
    ["S5", "PARTYKING 星悦里", ["来客"]],
    ["S6", "PARTYKING 钜潮荟", ["来客"]],
  ];
  const rows: AcceptancePrepRow[] = [];
  for (const [storeId, storeName, platforms] of stores) {
    for (const platform of platforms) {
      for (let index = 1; index <= 3; index += 1) {
        rows.push({
          id: `${storeId}-${platform}-${index}`,
          machine: `${storeName} ${platform}`,
          scope: `连续第${index}个十分钟窗`,
          status: "未测",
          evidenceRequired: true,
        });
      }
    }
  }
  return rows;
}

function realBusinessRows(): AcceptancePrepRow[] {
  const scopes = [
    "自然群聊", "九席分发", "群聊失败", "审批", "多端同步", "故障回切", "原生弹窗", "站内遮罩", "华为实控", "华为停控",
    "旧作业交接", "历史业务", "投放与直播", "评价与报表", "飞书与文件", "完整经营闭环", "稳定性",
  ];
  return scopes.map((scope, index) => ({id: `T${index + 1}`, machine: "实机业务", scope, status: "未测", evidenceRequired: true}));
}

export function buildAcceptance187Prep() {
  const rows = deploymentRows();
  const packages = packageRows();
  const categories = [
    {name: "原任务回归", count: 28, status: "未测"},
    {name: "三端安装包与安装", count: 21, status: "未测"},
    {name: "八机部署", count: 56, status: "未测"},
    {name: "云桌面窗口", count: 35, status: "未测"},
    {name: "五店十分钟业务窗", count: 30, status: "未测"},
    {name: "实机业务", count: 17, status: "未测"},
  ];
  return {
    schema: "prism-acceptance-187-prep-v1",
    totalItems: 187,
    passCount: 0,
    allStatus: "未测",
    categories,
    requiredFields: ["编号", "机器", "操作者", "时间", "步骤", "任务号", "预期", "实测", "证据引用", "判定", "失败原因", "修复提交", "复测", "独立复核人"],
    deploymentRows: rows,
    packageRows: packages,
    rows: [...regressionRows(), ...packages, ...machineAcceptanceRows(), ...businessWindowRows(), ...realBusinessRows()],
    note: "这是实包实测前的证据口径准备，不将离线测试、编译、分支交付或模拟结果计为通过。详细验收要求以 night/ACCEPTANCE.md 原文为准。",
  };
}

export function evaluateFleetPreflight(input: {
  inventory: unknown;
  targetArtifact?: unknown;
  now?: number;
  maxEvidenceAgeMs?: number;
}) {
  const now = input.now ?? Date.now();
  const reasons: string[] = [];
  const warnings: string[] = [];
  const inventory = validateFleetReadonlyInventory(input.inventory, {now, maxEvidenceAgeMs: input.maxEvidenceAgeMs});
  reasons.push(...inventory.reasons);
  warnings.push(...inventory.warnings);
  const artifact = validateDeploymentArtifactEvidence(input.targetArtifact);
  reasons.push(...artifact.reasons);
  warnings.push(...artifact.warnings);

  let destinationProbes = 0;
  let destinationBlocked = 0;
  let nodesWithVersionHash = 0;
  if (inventory.value) {
    for (const node of inventory.value.nodes) {
      if (node.artifact.version && sha256Ok(node.artifact.sha256)) nodesWithVersionHash += 1;
      if (artifact.value && node.role === "cloud") {
        if (node.artifact.artifactId !== artifact.value.artifactId) {
          reasons.push(`${nodeLabel(node.nodeId)} 当前制品标识与目标制品错件`);
        }
        if (node.artifact.version === artifact.value.version && node.artifact.sha256 !== artifact.value.sha256) {
          reasons.push(`${nodeLabel(node.nodeId)} 当前同版本制品摘要与目标制品不一致，按错件阻断`);
        }
      }
      for (const destination of DESTINATION_IDS) {
        destinationProbes += 1;
        const probe = node.destinations[destination];
        if (!probe || probe.observedEgress !== DESTINATION_EXPECTED_EGRESS[destination] || probe.usedDirect) destinationBlocked += 1;
      }
    }
  }

  const ok = reasons.length === 0;
  return {
    schema: "prism-seven-cloud-fleet-prep-v1",
    offlineOnly: true,
    ok,
    deployGate: ok ? "passed-offline-readiness-only" : "blocked",
    deploymentClaimed: false,
    serverAvailability: "unverified",
    reasons,
    warnings,
    authorizationRequired: [
      "已授权独立 SSH 管理端点、known_hosts 与操作员批准文件",
      "真实制品库、有效签名/公证或平台对应签名证据与 SHA-256 来源",
      "维护窗口、逐台备份写入授权和失败恢复授权",
      "真实业务进程的境内外授权检测端与同时间对照证据",
    ],
    grayPlan: buildGrayRolloutPlan(),
    acceptance187: buildAcceptance187Prep(),
    artifactCoverage: {
      nodesWithVersionHash,
      requiredNodes: FLEET_NODE_IDS.length,
      targetArtifactOk: artifact.ok === true,
    },
    destinationCoverage: {
      probes: destinationProbes,
      requiredProbes: FLEET_NODE_IDS.length * DESTINATION_IDS.length,
      blocked: destinationBlocked,
      expected: DESTINATION_EXPECTED_EGRESS,
    },
  };
}


function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function cloudIdArray(value: unknown): value is string[] {
  return stringArray(value) && value.every(item => CLOUD_SET.has(item));
}

export function validateDeploymentExecutionResult(value: unknown): {ok: boolean; reasons: string[]} {
  const reasons: string[] = [];
  if (!isObject(value)) {
    return {ok: false, reasons: ["部署执行结果必须是结构有效的显式成功对象"]};
  }
  if (value.ok !== true) reasons.push("部署执行结果缺少显式 ok=true");
  if (typeof value.dryRun !== "boolean") reasons.push("部署执行结果缺少 dryRun 布尔值");
  if (!cloudIdArray(value.applied)) reasons.push("部署执行结果 applied 必须是七云主机数组");
  if (!cloudIdArray(value.rolledBack)) reasons.push("部署执行结果 rolledBack 必须是七云主机数组");
  if (typeof value.rollbackVerified !== "boolean") reasons.push("部署执行结果缺少 rollbackVerified 布尔值");
  if (!Array.isArray(value.stages)) reasons.push("部署执行结果 stages 必须是数组");
  else {
    for (const [index, stage] of value.stages.entries()) {
      if (!isObject(stage) || !Number.isSafeInteger(stage.stage) || !cloudIdArray(stage.hosts) || !Array.isArray(stage.backups) || !Array.isArray(stage.probes)) {
        reasons.push(`部署执行结果 stage ${index + 1} 结构无效`);
      }
    }
  }
  if (!stringArray(value.reasons)) reasons.push("部署执行结果 reasons 必须是字符串数组");
  if (value.backups !== undefined && !Array.isArray(value.backups)) reasons.push("部署执行结果 backups 必须是数组");
  if (value.deploymentClaimed === true) reasons.push("部署执行结果不得声称已完成真实部署");
  if (value.serverAvailability === "verified") reasons.push("部署执行结果不得声称真实服务器可用性已验证");
  return {ok: reasons.length === 0, reasons};
}

export async function runGatedDeployment<T>(input: {
  inventory: unknown;
  targetArtifact?: unknown;
  now?: number;
  maxEvidenceAgeMs?: number;
  deploy: () => Promise<T>;
}): Promise<{
  ok: boolean;
  deployExecuted: boolean;
  deploymentClaimed: false;
  gate: ReturnType<typeof evaluateFleetPreflight>;
  result?: T;
  reasons: string[];
}> {
  const gate = evaluateFleetPreflight(input);
  if (!gate.ok) {
    return {
      ok: false,
      deployExecuted: false,
      deploymentClaimed: false,
      gate,
      reasons: gate.reasons,
    };
  }
  try {
    const result = await input.deploy();
    if (isObject(result) && result.ok === false) {
      const resultReasons = Array.isArray(result.reasons) ? result.reasons.map(String) : [];
      return {
        ok: false,
        deployExecuted: true,
        deploymentClaimed: false,
        gate,
        result,
        reasons: resultReasons.length ? resultReasons : ["部署执行返回失败"],
      };
    }
    const validResult = validateDeploymentExecutionResult(result);
    if (!validResult.ok) {
      return {
        ok: false,
        deployExecuted: true,
        deploymentClaimed: false,
        gate,
        result: isObject(result) ? result : undefined,
        reasons: ["部署执行未返回结构有效的显式成功", ...validResult.reasons],
      };
    }
    return {
      ok: true,
      deployExecuted: true,
      deploymentClaimed: false,
      gate,
      result,
      reasons: [],
    };
  } catch (error) {
    return {
      ok: false,
      deployExecuted: true,
      deploymentClaimed: false,
      gate,
      reasons: [error instanceof Error ? error.message : String(error)],
    };
  }
}
