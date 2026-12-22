// R76-DEPLOY-1026 additive SSH management adapter boundary.
// The adapter is fail-closed and auditable. It never reads private keys or
// passwords: OpenSSH agent/config remains outside the repository, BatchMode is
// mandatory, and tests must inject an offline command runner. Importing this
// module does not open any network connection.

import {spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {
  CLOUD_NODE_IDS,
  DESTINATION_EXPECTED_EGRESS,
  FLEET_NODE_IDS,
  type DestinationId,
  type FleetNodeId,
} from "./prism-seven-cloud-fleet-prep.ts";
import type {
  AppEgressProbe,
  ManagementExecutor,
  ObservedEgress,
  OperatorApproval,
  VersionProbe,
  VmSnapshot,
} from "./prism-seven-cloud-adapter.ts";
import type {SevenCloudId} from "./prism-seven-cloud-deploy.ts";
import {validateOperatorApproval} from "./prism-seven-cloud-adapter.ts";

export const SSH_MANAGEMENT_SCHEMA = "prism-seven-cloud-ssh-v1";
export const SSH_MANAGEMENT_INTERFACE = "prism-ssh-mgmt-v1";
export const SSH_REAL_TRANSPORT_REQUIRED = "SSH 真实传输必须由已授权操作员显式接入；默认失败关闭";

const CLOUD_SET = new Set<string>(CLOUD_NODE_IDS);
const FLEET_SET = new Set<string>(FLEET_NODE_IDS);
const SIGNATURE_STATES = new Set(["signed-valid", "signed-unverified", "unsigned"]);
const OBSERVED_EGRESS = new Set(["vultr", "five-store", "direct", "unknown"]);
const EGRESS_EVIDENCE_MAX_AGE_MS = 5 * 60_000;
const FORBIDDEN_KEY_PATTERN = /^(password|passwd|passphrase|secret|token|credential|credentials|privatekey|privatekeyfile|keyfile|identityfile)$/i;
const SECRET_VALUE_PATTERN = /(BEGIN [A-Z ]*PRIVATE KEY|password\s*=|passwd\s*=|token\s*=|secret\s*=|口令|密码|凭据)/i;
const PLACEHOLDER_PATTERN = /(^|\b)(ref:|placeholder\b|占位)/i;

type JsonObject = Record<string, unknown>;

export type SshManagementConfig = {
  schema: typeof SSH_MANAGEMENT_SCHEMA;
  interface: typeof SSH_MANAGEMENT_INTERFACE;
  artifact: {
    artifactId: string;
    version: string;
    sha256: string;
    source: {kind: "https-manifest"; uri: string};
    signature: {state: "signed-valid" | "signed-unverified" | "unsigned"; evidenceRef: string; installable: boolean};
  };
  process: {appId: string; processName: string; serviceUnit: string};
  remoteHelper: {path: string; timeoutMs?: number};
  ssh: {port: number; connectTimeoutSec: number; knownHostsFile?: string};
  hosts: Record<FleetNodeId, {
    alias: string;
    user: string;
    host: string;
    port?: number;
    managementIdentity: string;
    process?: {appId: string; processName: string; serviceUnit: string};
  }>;
};

export type SshCommandRequest = {
  hostId: FleetNodeId;
  operation: string;
  destination?: DestinationId;
  target: string;
  port: number;
  remoteCommand: string;
  timeoutMs: number;
  connectTimeoutSec: number;
  knownHostsFile?: string;
};

export type SshCommandResult = {
  status: number;
  stdout: string;
  stderr: string;
};

export type SshCommandRunner = (request: SshCommandRequest) => Promise<SshCommandResult>;

export type DestinationEgressProbe = Omit<AppEgressProbe, "hostId"> & {
  hostId: FleetNodeId;
  destination: DestinationId;
};

export type SshAuditEvent = {
  schema: "prism-ssh-management-audit-v1";
  at: number;
  hostId: FleetNodeId;
  operation: string;
  destination?: DestinationId;
  targetSha256: string;
  remoteCommand: string;
  status?: number;
  durationMs: number;
  stdoutBytes: number;
  stderrBytes: number;
  error?: string;
};

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function sha256Ok(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function safeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function base64UrlEncodeUtf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function safeString(value: unknown): value is string {
  const clean = text(value);
  return clean !== "" && !SECRET_VALUE_PATTERN.test(clean) && !PLACEHOLDER_PATTERN.test(clean);
}

function validEndpointPart(value: unknown): value is string {
  const clean = text(value);
  return clean !== "" && !/[\s@/\\]/.test(clean) && !SECRET_VALUE_PATTERN.test(clean) && !PLACEHOLDER_PATTERN.test(clean);
}

function validHttpsArtifactUri(value: unknown): value is string {
  if (!safeString(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

function validHelperPath(value: unknown): value is string {
  const clean = text(value);
  if (!clean || clean.includes("..") || /[\s;&|`$]/.test(clean)) return false;
  return clean.startsWith("/") || /^[A-Za-z]:[\\/]/.test(clean);
}

function validLocalPath(value: unknown): value is string {
  const clean = text(value);
  if (!clean || /[\0]/.test(clean)) return false;
  return clean.startsWith("/") || /^[A-Za-z]:[\\/]/.test(clean);
}

function forbiddenKeyPaths(value: unknown, path = "$", out: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((item, index) => forbiddenKeyPaths(item, `${path}[${index}]`, out));
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      const compact = key.replace(/[^a-z]/gi, "");
      if (FORBIDDEN_KEY_PATTERN.test(compact)) out.push(`${path}.${key}`);
      forbiddenKeyPaths(item, `${path}.${key}`, out);
    }
  }
  return out;
}

function validateProcess(value: unknown, label: string, reasons: string[]): void {
  if (!isObject(value)) {
    reasons.push(`${label} 缺少真实进程身份`);
    return;
  }
  if (!safeString(value.appId)) reasons.push(`${label} 缺少业务应用标识`);
  if (!safeString(value.processName)) reasons.push(`${label} 缺少真实进程名`);
  if (!safeString(value.serviceUnit)) reasons.push(`${label} 缺少服务单元或启动身份`);
}

export function validateSshManagementConfig(value: unknown): {ok: boolean; config?: SshManagementConfig; reasons: string[]; warnings: string[]} {
  const reasons: string[] = [];
  const warnings: string[] = [];
  if (!isObject(value)) return {ok: false, reasons: ["SSH 管理配置必须是对象"], warnings};
  for (const path of forbiddenKeyPaths(value)) reasons.push(`SSH 管理配置禁止包含凭据或密钥字段: ${path}`);
  if (value.schema !== SSH_MANAGEMENT_SCHEMA) reasons.push(`SSH 管理配置 schema 必须是 ${SSH_MANAGEMENT_SCHEMA}`);
  if (value.interface !== SSH_MANAGEMENT_INTERFACE) reasons.push(`SSH 管理接口必须是 ${SSH_MANAGEMENT_INTERFACE}`);

  if (!isObject(value.artifact)) {
    reasons.push("缺少目标部署制品证据");
  } else {
    const artifact = value.artifact;
    if (!safeString(artifact.artifactId)) reasons.push("目标部署制品缺少标识");
    if (!safeString(artifact.version)) reasons.push("目标部署制品缺少版本");
    if (!sha256Ok(artifact.sha256)) reasons.push("目标部署制品 sha256 摘要缺失或格式无效");
    if (!isObject(artifact.source) || artifact.source.kind !== "https-manifest" || !validHttpsArtifactUri(artifact.source.uri)) {
      reasons.push("目标部署制品来源必须是不含凭据、查询或重定向空位的 HTTPS manifest 地址");
    }
    if (!isObject(artifact.signature) || !SIGNATURE_STATES.has(String(artifact.signature.state))) {
      reasons.push("目标部署制品缺少签名状态");
    } else {
      if (!safeString(artifact.signature.evidenceRef)) reasons.push("目标部署制品缺少签名证据引用");
      if (typeof artifact.signature.installable !== "boolean") reasons.push("目标部署制品缺少 installable 判定");
      if (artifact.signature.state !== "signed-valid") {
        warnings.push("目标部署制品未验证有效签名，verifyArtifact 将失败关闭");
        if (artifact.signature.installable === true) reasons.push("未验证有效签名的制品不得声称 installable");
      }
    }
  }

  validateProcess(value.process, "默认业务进程", reasons);

  if (!isObject(value.remoteHelper) || !validHelperPath(value.remoteHelper.path)) {
    reasons.push("远端管理 helper 路径必须是绝对路径且不含 shell 元字符");
  } else if (value.remoteHelper.timeoutMs !== undefined) {
    const timeout = value.remoteHelper.timeoutMs;
    if (!finiteNumber(timeout) || timeout <= 0 || timeout > 30_000) reasons.push("远端管理 helper timeoutMs 必须在 1..30000");
  }

  if (!isObject(value.ssh)) {
    reasons.push("缺少 ssh 连接非密配置");
  } else {
    const port = value.ssh.port;
    const connectTimeoutSec = value.ssh.connectTimeoutSec;
    if (!safeInteger(port) || port < 1 || port > 65535) reasons.push("ssh.port 必须是 1..65535");
    if (!finiteNumber(connectTimeoutSec) || connectTimeoutSec < 1 || connectTimeoutSec > 30) reasons.push("ssh.connectTimeoutSec 必须在 1..30 秒");
    if (!validLocalPath(value.ssh.knownHostsFile)) reasons.push("必须显式提供本地绝对路径 knownHostsFile，禁止隐式信任主机密钥");
  }

  if (!isObject(value.hosts)) {
    reasons.push("缺少八机 SSH 主机清单");
  } else {
    for (const key of Object.keys(value.hosts)) {
      if (!FLEET_SET.has(key)) reasons.push(`SSH 主机清单含未知机器 ${key}`);
    }
    for (const id of FLEET_NODE_IDS) {
      const host = value.hosts[id];
      const label = id === "windows" ? "五店机" : `云${id}`;
      if (!isObject(host)) {
        reasons.push(`SSH 主机清单缺 ${label}（${id}）`);
        continue;
      }
      if (!safeString(host.alias)) reasons.push(`${label} 缺少脱敏别名`);
      if (!validEndpointPart(host.user)) reasons.push(`${label} SSH 用户缺失或含非法字符`);
      if (!validEndpointPart(host.host)) reasons.push(`${label} SSH 主机缺失、占位或含非法字符`);
      if (host.port !== undefined) {
        const hostPort = host.port;
        if (!safeInteger(hostPort) || hostPort < 1 || hostPort > 65535) reasons.push(`${label} SSH 端口无效`);
      }
      if (!safeString(host.managementIdentity)) reasons.push(`${label} 缺少管理身份`);
      if (host.process !== undefined) validateProcess(host.process, `${label} 业务进程`, reasons);
    }
  }

  if (reasons.length) return {ok: false, reasons, warnings};
  return {ok: true, config: value as SshManagementConfig, reasons: [], warnings};
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function observedEgress(value: unknown): ObservedEgress {
  return value === "vultr" || value === "five-store" || value === "direct" || value === "unknown" ? value : "unknown";
}

function assertCloudNode(hostId: FleetNodeId): asserts hostId is Extract<FleetNodeId, SevenCloudId> {
  if (!CLOUD_SET.has(hostId)) throw new Error(`${hostId} 不是七云部署目标；五店机仅参与只读预检与执行权核验`);
}

export function createBlockedSshCommandRunner(): SshCommandRunner {
  return async () => {
    throw new Error(SSH_REAL_TRANSPORT_REQUIRED);
  };
}

export function createOpenSshRunner(options: {sshPath?: string} = {}): SshCommandRunner {
  const sshPath = options.sshPath ?? "ssh";
  return request => new Promise((resolve, reject) => {
    const args = [
      "-o", "BatchMode=yes",
      "-o", "StrictHostKeyChecking=yes",
      "-o", `ConnectTimeout=${Math.ceil(request.connectTimeoutSec)}`,
    ];
    if (request.knownHostsFile) args.push("-o", `UserKnownHostsFile=${request.knownHostsFile}`);
    args.push("-p", String(request.port), request.target, request.remoteCommand);
    const child = spawn(sshPath, args, {stdio: ["ignore", "pipe", "pipe"]});
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) child.kill("SIGTERM");
    }, request.timeoutMs + request.connectTimeoutSec * 1000 + 1_000);
    child.stdout.on("data", (chunk: {toString(): string}) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: {toString(): string}) => {
      stderr += chunk.toString();
    });
    child.on("error", (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({status: code ?? 255, stdout, stderr});
    });
  });
}

export function createSshManagementClient(input: {
  config: unknown;
  approval?: OperatorApproval;
  purpose?: OperatorApproval["purpose"];
  now?: number;
  runner?: SshCommandRunner;
  audit?: (event: SshAuditEvent) => void;
}): ManagementExecutor & {
  kind: "live-client";
  probeDestinationEgress(hostId: FleetNodeId, destination: DestinationId): Promise<DestinationEgressProbe>;
  readonlyInventory(hostId: FleetNodeId): Promise<JsonObject>;
} {
  const checked = validateOperatorApproval(input.approval, input.purpose ?? "seven-cloud-deploy", input.now ?? Date.now());
  if (!checked.ok) throw new Error(checked.reasons.join("；"));
  const readonlyHosts = (input.approval as unknown as {readonlyHosts?: unknown})?.readonlyHosts;
  if (!Array.isArray(readonlyHosts)) {
    throw new Error("批准未覆盖八机只读管理范围（含五店机 windows）");
  }
  const readonlySet = new Set<string>();
  for (const host of readonlyHosts) {
    if (typeof host !== "string" || !FLEET_SET.has(host)) throw new Error(`只读授权含未知机器 ${String(host)}，不在八机识别范围`);
    if (readonlySet.has(host)) throw new Error(`只读授权机器 ${host} 重复`);
    readonlySet.add(host);
  }
  if (!FLEET_NODE_IDS.every(id => readonlySet.has(id))) {
    throw new Error("批准未覆盖八机只读管理范围（含五店机 windows）");
  }
  const validated = validateSshManagementConfig(input.config);
  if (!validated.ok || !validated.config) throw new Error(validated.reasons.join("；"));
  const config = validated.config;
  const runner = input.runner ?? createBlockedSshCommandRunner();
  const timeoutMs = config.remoteHelper.timeoutMs ?? 5_000;

  const execute = async (hostId: FleetNodeId, operation: string, args: string[] = [], destination?: DestinationId): Promise<JsonObject> => {
    const host = config.hosts[hostId];
    if (!host) throw new Error(`未知机器 ${hostId}`);
    const target = `${host.user}@${host.host}`;
    const remoteCommand = [shellQuote(config.remoteHelper.path), shellQuote(operation), ...args.map(shellQuote)].join(" ");
    const started = Date.now();
    let result: SshCommandResult | undefined;
    let errorText: string | undefined;
    try {
      result = await runner({
        hostId,
        operation,
        destination,
        target,
        port: host.port ?? config.ssh.port,
        remoteCommand,
        timeoutMs,
        connectTimeoutSec: config.ssh.connectTimeoutSec,
        knownHostsFile: config.ssh.knownHostsFile,
      });
    } catch (error) {
      errorText = error instanceof Error ? error.message : String(error);
    }
    const event: SshAuditEvent = {
      schema: "prism-ssh-management-audit-v1",
      at: Date.now(),
      hostId,
      operation,
      destination,
      targetSha256: hashText(target),
      remoteCommand,
      status: result?.status,
      durationMs: Date.now() - started,
      stdoutBytes: result ? utf8ByteLength(result.stdout) : 0,
      stderrBytes: result ? utf8ByteLength(result.stderr) : 0,
      error: errorText,
    };
    input.audit?.(event);
    if (errorText) throw new Error(`${hostId} SSH 管理命令失败: ${errorText}`);
    if (!result || result.status !== 0) throw new Error(`${hostId} SSH 管理命令退出 ${result?.status ?? "未知"}`);
    let body: unknown;
    try {
      body = JSON.parse(result.stdout);
    } catch {
      throw new Error(`${hostId} 管理响应不是有效 JSON，协议畸形`);
    }
    if (!isObject(body)) throw new Error(`${hostId} 管理响应必须是 JSON 对象`);
    if (body.interface !== SSH_MANAGEMENT_INTERFACE) throw new Error(`${hostId} 管理接口不受支持`);
    if (body.hostId !== hostId) throw new Error(`${hostId} 管理身份不匹配`);
    return body;
  };

  const verifyArtifactOnHost = async (hostId: FleetNodeId, version: string) => {
    if (version !== config.artifact.version) return {ok: false, reason: "制品版本与配置不一致"};
    if (config.artifact.signature.state !== "signed-valid" || config.artifact.signature.installable !== true) {
      return {ok: false, reason: "制品未验证有效签名，不能进入可安装部署"};
    }
    const body = await execute(hostId, "verify-artifact", ["--version", version, "--sha256", config.artifact.sha256]);
    if (body.version !== version || body.sha256 !== config.artifact.sha256) {
      return {ok: false, reason: "远端制品摘要或版本不匹配"};
    }
    return {ok: true, sha256: config.artifact.sha256};
  };
  const verifyArtifact = async (version: string) => await verifyArtifactOnHost("01", version);

  const probeVersion = async (hostId: FleetNodeId): Promise<VersionProbe> => {
    assertCloudNode(hostId);
    const body = await execute(hostId, "version", ["--host", hostId]);
    const processConfig = config.hosts[hostId].process ?? config.process;
    if (!safeString(body.version) || typeof body.processRunning !== "boolean") throw new Error(`${hostId} 版本或进程状态证据不足`);
    if (body.processRunning === true && !safeString(body.processId)) throw new Error(`${hostId} 独立进程证据不足`);
    if (body.processName !== processConfig.processName || body.serviceUnit !== processConfig.serviceUnit) throw new Error(`${hostId} 真实业务进程身份不匹配`);
    if (body.version === config.artifact.version && body.sha256 !== config.artifact.sha256) throw new Error(`${hostId} 已安装制品摘要不匹配`);
    return {hostId, version: String(body.version), processRunning: body.processRunning === true};
  };

  const probeAppEgress = async (hostId: FleetNodeId): Promise<AppEgressProbe> => {
    assertCloudNode(hostId);
    const body = await execute(hostId, "egress", ["--host", hostId]);
    const observedAt = body.observedAt;
    if (!safeString(body.evidenceId) || !finiteNumber(observedAt)) throw new Error(`${hostId} 缺少独立出口证据`);
    const observedNow = Date.now();
    if (observedAt > observedNow + 5_000 || observedNow - observedAt > EGRESS_EVIDENCE_MAX_AGE_MS) throw new Error(`${hostId} 出口证据过期`);
    const egress = observedEgress(body.egress);
    if (egress === "direct" || body.usedDirect === true) throw new Error(`${hostId} 检测到直连，禁止回落`);
    const processConfig = config.hosts[hostId].process ?? config.process;
    if (text(body.appId) !== processConfig.appId) throw new Error(`${hostId} 真实业务进程应用标识不匹配`);
    return {
      hostId,
      appId: text(body.appId),
      appRunning: body.processRunning === true,
      egress,
      usedDirect: body.usedDirect === true,
    };
  };

  const probeDestinationEgress = async (hostId: FleetNodeId, destination: DestinationId): Promise<DestinationEgressProbe> => {
    const body = await execute(hostId, "egress-destination", ["--host", hostId, "--destination", destination], destination);
    if (body.destination !== destination) throw new Error(`${hostId} ${destination} 目的地响应错配`);
    const observedAt = body.observedAt;
    if (!safeString(body.evidenceId) || !finiteNumber(observedAt)) throw new Error(`${hostId} ${destination} 缺少独立出口证据`);
    const observedNow = Date.now();
    if (observedAt > observedNow + 5_000 || observedNow - observedAt > EGRESS_EVIDENCE_MAX_AGE_MS) throw new Error(`${hostId} ${destination} 出口证据过期`);
    const egress = observedEgress(body.egress);
    if (egress === "direct" || body.usedDirect === true) throw new Error(`${hostId} ${destination} 检测到直连，禁止回落`);
    const expected = DESTINATION_EXPECTED_EGRESS[destination];
    if (egress !== expected) throw new Error(`${hostId} ${destination} 出口错配: ${egress}，应为 ${expected}`);
    const processConfig = config.hosts[hostId].process ?? config.process;
    if (text(body.appId) !== processConfig.appId) throw new Error(`${hostId} ${destination} 真实业务进程应用标识不匹配`);
    return {
      hostId,
      destination,
      appId: text(body.appId),
      appRunning: body.processRunning === true,
      egress,
      usedDirect: body.usedDirect === true,
    };
  };

  const client = {
    kind: "live-client" as const,
    verifyArtifact,
    async backup(hostId: FleetNodeId): Promise<VmSnapshot> {
      assertCloudNode(hostId);
      const body = await execute(hostId, "backup", ["--host", hostId]);
      if (!safeString(body.version) || !safeString(body.appId) || typeof body.appRunning !== "boolean" || !OBSERVED_EGRESS.has(String(body.egress)) || body.managementReachable !== true) {
        throw new Error(`${hostId} 备份不完整`);
      }
      const backupEgress = observedEgress(body.egress);
      if (backupEgress !== "vultr" && backupEgress !== "five-store") throw new Error(`${hostId} 备份出口未知或直连，不能作为可恢复锚点`);
      return {
        hostId,
        version: String(body.version),
        appId: String(body.appId),
        appRunning: body.appRunning === true,
        egress: backupEgress,
        managementReachable: true,
      };
    },
    async apply(hostId: FleetNodeId, version: string, appId: string) {
      assertCloudNode(hostId);
      const processConfig = config.hosts[hostId].process ?? config.process;
      if (appId !== processConfig.appId) throw new Error(`${hostId} 应用标识与真实业务进程不符`);
      await probeDestinationEgress(hostId, "domestic");
      await probeDestinationEgress(hostId, "overseas");
      const verified = await verifyArtifactOnHost(hostId, version);
      if (!verified.ok) throw new Error(verified.reason ?? "制品未通过校验");
      const body = await execute(hostId, "stage-install", ["--host", hostId, "--version", version, "--app-id", appId, "--sha256", config.artifact.sha256]);
      if (body.staged !== true || body.version !== version) throw new Error(`${hostId} 分阶段安装响应畸形`);
      if (body.sha256 !== config.artifact.sha256) throw new Error(`${hostId} 已安装制品摘要不匹配`);
    },
    probeVersion,
    probeAppEgress,
    probeDestinationEgress,
    async readonlyInventory(hostId: FleetNodeId): Promise<JsonObject> {
      return await execute(hostId, "readonly-precheck", ["--host", hostId]);
    },
    async restore(snapshot: VmSnapshot) {
      const hostId = snapshot.hostId as FleetNodeId;
      assertCloudNode(hostId);
      const snapshotPayload = base64UrlEncodeUtf8(JSON.stringify(snapshot));
      const body = await execute(hostId, "restore", ["--host", hostId, "--snapshot-base64url", snapshotPayload]);
      if (body.restored !== true) throw new Error(`${hostId} 恢复响应畸形`);
      const version = await probeVersion(hostId);
      const app = await probeAppEgress(hostId);
      if (version.version !== snapshot.version || version.processRunning !== snapshot.appRunning || app.appId !== snapshot.appId || app.appRunning !== snapshot.appRunning || app.egress !== snapshot.egress) {
        throw new Error(`${hostId} 恢复后复核失败`);
      }
    },
  };
  return client as ManagementExecutor & typeof client;
}
