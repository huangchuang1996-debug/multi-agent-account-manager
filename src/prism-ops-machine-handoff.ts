// PRISM1222-H02 五店经营执行机器交接契约。
// 只表达经核切换记录、显式机器身份和时间分轨；不连接设备、不推导真实切换时间。

export const OPS_MACHINE_TRANSITION_SCHEMA = "ops-fivestore-machine-transition-v1";

export type OpsMachineSide = "legacy" | "next";

export interface OpsMachineEndpoint {
  machineId: string;
  label: string;
  hostDeviceIds: string[];
  hostDeviceNames: string[];
}

export interface OpsMachineHandoffTransition {
  schema: typeof OPS_MACHINE_TRANSITION_SCHEMA;
  transitionId: string;
  verificationStatus: "verified";
  effectiveAtMs: number;
  verifiedAtMs: number;
  evidenceRef: string;
  legacy: OpsMachineEndpoint;
  next: OpsMachineEndpoint;
}

type Result<T> = {ok: true; value: T} | {ok: false; reason: string};

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const GENERIC_MACHINE_IDS = new Set(["windows", "storemachine", "wudian", "wudianji", "五店机"]);
const SENSITIVE_RE = /https?:\/\/\S+|cookie|token|secret|password|bearer|api[-_ ]?key|sk-[a-z0-9_-]{8,}|密钥|密码|验证码/i;

function text(value: unknown, max = 160) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : "";
}

function finiteMs(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 0;
}

export function canonicalOpsMachineId(value: unknown) {
  return text(value, 120).replace(/\s+/g, " ");
}

export function opsMachineIdIsGeneric(value: unknown) {
  const canonical = canonicalOpsMachineId(value).toLowerCase();
  const compact = canonical.replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
  return GENERIC_MACHINE_IDS.has(canonical) || GENERIC_MACHINE_IDS.has(compact);
}

function stringList(value: unknown, maxItems = 24) {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const canonical = canonicalOpsMachineId(item);
    if (!canonical || out.includes(canonical) || out.length >= maxItems) continue;
    out.push(canonical);
  }
  return out;
}

function endpoint(input: unknown, side: string): Result<OpsMachineEndpoint> {
  if (!isObject(input)) return {ok: false, reason: `切换记录${side}机器不是结构化对象`};
  const machineId = canonicalOpsMachineId(input.machineId);
  const label = text(input.label, 120);
  if (!machineId) return {ok: false, reason: `切换记录缺${side}机器显式身份`};
  if (opsMachineIdIsGeneric(machineId)) return {ok: false, reason: `切换记录${side}机器不得用五店机/windows泛称冒充显式身份`};
  if (!label) return {ok: false, reason: `切换记录缺${side}机器非密显示名`};
  if (SENSITIVE_RE.test(machineId) || SENSITIVE_RE.test(label)) return {ok: false, reason: `切换记录${side}机器字段含敏感特征`};
  const hostDeviceIds = stringList(input.hostDeviceIds);
  const hostDeviceNames = stringList(input.hostDeviceNames);
  for (const item of [...hostDeviceIds, ...hostDeviceNames]) {
    if (opsMachineIdIsGeneric(item)) return {ok: false, reason: `切换记录${side}主机匹配凭据不得用五店机/windows泛称通配`};
    if (SENSITIVE_RE.test(item)) return {ok: false, reason: `切换记录${side}主机字段含敏感特征`};
  }
  return {ok: true, value: {machineId, label, hostDeviceIds, hostDeviceNames}};
}

export function normalizeOpsMachineTransition(input: unknown): Result<OpsMachineHandoffTransition> {
  if (!isObject(input)) return {ok: false, reason: "机器切换记录不是结构化对象"};
  if (input.schema !== OPS_MACHINE_TRANSITION_SCHEMA) return {ok: false, reason: "机器切换记录 schema 不符"};
  const transitionId = text(input.transitionId, 160);
  const verificationStatus = text(input.verificationStatus, 40);
  const effectiveAtMs = finiteMs(input.effectiveAtMs);
  const verifiedAtMs = finiteMs(input.verifiedAtMs);
  const evidenceRef = text(input.evidenceRef, 240);
  if (!transitionId || /\s/.test(transitionId)) return {ok: false, reason: "机器切换记录缺有效切换号"};
  if (verificationStatus !== "verified") return {ok: false, reason: "机器切换记录缺已核验状态，未核时间不得使用"};
  if (!effectiveAtMs) return {ok: false, reason: "机器切换记录缺有效切换时间"};
  if (!verifiedAtMs) return {ok: false, reason: "机器切换记录缺核验时间"};
  if (verifiedAtMs < effectiveAtMs) return {ok: false, reason: "机器切换核验时间早于生效时间，计划或预演不得冒充已核验切换"};
  if (!evidenceRef) return {ok: false, reason: "机器切换记录缺证据引用"};
  if (SENSITIVE_RE.test(transitionId) || SENSITIVE_RE.test(evidenceRef)) return {ok: false, reason: "机器切换记录编号或证据引用含敏感特征"};
  const legacy = endpoint(input.legacy, "原机");
  if (!legacy.ok) return legacy;
  const next = endpoint(input.next, "新机");
  if (!next.ok) return next;
  if (legacy.value.machineId === next.value.machineId) return {ok: false, reason: "机器切换记录两端必须相异，同机不得冒充切换"};
  const legacyTokens = endpointTokens(legacy.value);
  const overlap = [...endpointTokens(next.value)].filter((token) => legacyTokens.has(token));
  if (overlap.length) return {ok: false, reason: "机器切换记录两端主机匹配凭据重叠，无法证明两台相异机器"};
  return {ok: true, value: {
    schema: OPS_MACHINE_TRANSITION_SCHEMA,
    transitionId,
    verificationStatus: "verified",
    effectiveAtMs,
    verifiedAtMs,
    evidenceRef,
    legacy: legacy.value,
    next: next.value,
  }};
}

export function opsMachineSideForTime(transition: OpsMachineHandoffTransition, atMs: number): OpsMachineSide | null {
  if (!Number.isFinite(atMs)) return null;
  return atMs < transition.effectiveAtMs ? "legacy" : "next";
}

export function opsMachineEndpointForSide(transition: OpsMachineHandoffTransition, side: OpsMachineSide) {
  return side === "legacy" ? transition.legacy : transition.next;
}

export function opsMachineSideById(transition: OpsMachineHandoffTransition, machineId: unknown): OpsMachineSide | null {
  const canonical = canonicalOpsMachineId(machineId);
  if (!canonical) return null;
  if (canonical === transition.legacy.machineId) return "legacy";
  if (canonical === transition.next.machineId) return "next";
  return null;
}

function endpointTokens(machine: OpsMachineEndpoint) {
  return new Set([
    machine.machineId,
    ...machine.hostDeviceIds,
    ...machine.hostDeviceNames,
  ].map(canonicalOpsMachineId).filter(Boolean));
}

export function opsMachineEndpointMatches(machine: OpsMachineEndpoint, hostDeviceId: unknown, hostDeviceName: unknown) {
  const tokens = endpointTokens(machine);
  const hostId = canonicalOpsMachineId(hostDeviceId);
  const hostName = canonicalOpsMachineId(hostDeviceName);
  return Boolean((hostId && tokens.has(hostId)) || (hostName && tokens.has(hostName)));
}

export function validateOpsMachineExecutionTiming(input: {
  transition: OpsMachineHandoffTransition;
  machineId: unknown;
  issuedAtMs: number;
  stageAtMs?: number;
  artifactCapturedAtMs?: number;
}): {ok: true} | {ok: false; reason: string} {
  const machineId = canonicalOpsMachineId(input.machineId);
  const side = opsMachineSideById(input.transition, machineId);
  if (!side) return {ok: false, reason: "执行机器身份不在经核切换记录两端，独立身份不可省"};
  if (!Number.isFinite(input.issuedAtMs)) return {ok: false, reason: "一次性挑战签发时间无效"};
  const issueSide = opsMachineSideForTime(input.transition, input.issuedAtMs);
  if (!issueSide) return {ok: false, reason: "一次性挑战签发时间无效"};
  if (issueSide !== side) {
    return {ok: false, reason: side === "legacy" ? "原机只能在经核切换前签发挑战" : "Lenovo只能在经核切换时刻起签发挑战"};
  }
  const boundaryCheck = (label: string, atMs: number | undefined) => {
    if (atMs === undefined) return "";
    if (!Number.isFinite(atMs)) return `${label}时间无效`;
    if (side === "legacy" && atMs >= input.transition.effectiveAtMs) return `经核切换后原机不得继续执行或产生${label}`;
    if (side === "next" && atMs < input.transition.effectiveAtMs) return `Lenovo不得使用经核切换前的${label}`;
    return "";
  };
  const stageError = boundaryCheck("执行回执", input.stageAtMs);
  if (stageError) return {ok: false, reason: stageError};
  const artifactError = boundaryCheck("原件采集时间", input.artifactCapturedAtMs);
  if (artifactError) return {ok: false, reason: artifactError};
  return {ok: true};
}
