// prism-mgmt-v1 client. HTTPS endpoints come only from external config.
// Real server availability stays blocked unless an offline transport is injected.
import {createHash} from "node:crypto";
import {spawn, type ChildProcessWithoutNullStreams} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {
  SEVEN_CLOUD_IDS,
  regionOf,
  type SevenCloudId,
} from "./prism-seven-cloud-deploy.ts";
import type {
  AppEgressProbe,
  ManagementExecutor,
  NonsecretDeployConfig,
  ObservedEgress,
  OperatorApproval,
  VersionProbe,
  VmSnapshot,
} from "./prism-seven-cloud-adapter.ts";
import {validateOperatorApproval} from "./prism-seven-cloud-adapter.ts";

export const MISSING_MANAGEMENT_DEPENDENCY = [
  "缺少已批准管理协议与逐机管理端点",
  "缺少远端制品库与 SHA-256 校验源",
  "缺少 prism-cloud-agent 独立进程探测方式",
  "缺少应用观察出口探针",
  "缺少管理通道备份与恢复接口",
  "缺少不含凭据的 live 管理配置",
].join("；");

export const REAL_SERVER_BLOCKED = "真实服务器可用性已显式阻断，禁止直连回落";
export const SERVER_AVAILABILITY_UNVERIFIED = "unverified";
const EGRESS_EVIDENCE_MAX_AGE_MS = 5 * 60_000;

export type ManagementClientKind = "live-client" | "simulation";

export type LiveManagementConfig = {
  schema: "prism-seven-cloud-mgmt-v1";
  interface: "prism-mgmt-v1" | "unknown";
  artifact: {version: string; sha256: string; source: string};
  hosts: Record<SevenCloudId, {managementEndpoint: string}>;
};

export type ArtifactEvidence = {
  path: string;
  sha256: string;
};

export type ManagementHttpRequest = {
  url: string;
  method: "GET" | "POST";
  body?: unknown;
  timeoutMs: number;
  redirect: "error";
};

export type ManagementHttpResponse = {
  status: number;
  body: unknown;
  redirected?: boolean;
};

export type ManagementHttpTransport = {
  request(input: ManagementHttpRequest): Promise<ManagementHttpResponse>;
};

type Rpc = (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function isHttpsUrl(value: string) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

function joinEndpoint(base: string, path: string) {
  return `${base.replace(/\/+$/, "")}${path}`;
}

export function isFileFixtureRoot(value: string | undefined) {
  if (!value) return false;
  return existsSync(value) || value.includes("/hosts") || value.endsWith(".json");
}

export function validateLiveManagementConfig(value: unknown): {ok: boolean; config?: LiveManagementConfig; reasons: string[]} {
  const reasons: string[] = [];
  if (!value || typeof value !== "object") {
    return {ok: false, reasons: [MISSING_MANAGEMENT_DEPENDENCY, "缺少真实管理配置"]};
  }
  const raw = value as Partial<LiveManagementConfig>;
  if (raw.schema !== "prism-seven-cloud-mgmt-v1") reasons.push("管理配置 schema 必须是 prism-seven-cloud-mgmt-v1");
  if (raw.interface !== "prism-mgmt-v1") reasons.push("服务器接口不受支持");
  if (!raw.artifact?.version?.trim() || !raw.artifact.sha256?.trim() || !raw.artifact.source?.trim()) {
    reasons.push("缺少远端制品版本、校验和或来源");
  }
  if (raw.artifact?.sha256 && !/^[a-f0-9]{64}$/i.test(raw.artifact.sha256)) reasons.push("制品摘要格式无效");
  if (raw.artifact?.source && !isHttpsUrl(raw.artifact.source)) reasons.push("制品来源必须是不含凭据的 HTTPS 地址");
  for (const id of SEVEN_CLOUD_IDS) {
    const endpoint = raw.hosts?.[id]?.managementEndpoint?.trim() ?? "";
    if (!endpoint) reasons.push(`缺少云机 ${id} 管理端点`);
    else if (!isHttpsUrl(endpoint)) reasons.push(`云机 ${id} 管理端点必须是不含凭据的 HTTPS 地址`);
  }
  if (reasons.length) return {ok: false, reasons};
  return {ok: true, config: raw as LiveManagementConfig, reasons: []};
}

export function createBlockedRealManagementTransport(): ManagementHttpTransport {
  return {
    async request() {
      throw new Error(REAL_SERVER_BLOCKED);
    },
  };
}

export function createHttpsManagementTransport(): ManagementHttpTransport {
  return {
    async request(input) {
      const parsed = new URL(input.url);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
        throw new Error("管理请求必须使用不含凭据的 HTTPS，禁止直连回落");
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), input.timeoutMs);
      try {
        const response = await fetch(input.url, {
          method: input.method,
          redirect: "error",
          signal: controller.signal,
          headers: input.body ? {"content-type": "application/json"} : undefined,
          body: input.body ? JSON.stringify(input.body) : undefined,
        });
        const text = await response.text();
        let body: unknown = text;
        try {
          body = text ? JSON.parse(text) : {};
        } catch {
          body = {raw: text};
        }
        const redirected = Boolean(response.redirected) || (response.status >= 300 && response.status < 400);
        return {status: response.status, body, redirected};
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw new Error("管理请求已取消或超时");
        if (error instanceof Error && /redirect/i.test(error.message)) {
          throw new Error("管理通道发生重定向，已拒绝");
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} 响应畸形`);
  return value as Record<string, unknown>;
}

function observedEgress(value: unknown): ObservedEgress {
  if (value === "vultr" || value === "five-store" || value === "direct" || value === "unknown") return value;
  return "unknown";
}

function expectedEgressOf(hostId: SevenCloudId): "vultr" | "five-store" {
  return regionOf(hostId) === "overseas" ? "vultr" : "five-store";
}

function isCompleteBackup(snapshot: Record<string, unknown>, hostId: SevenCloudId) {
  return snapshot.hostId === hostId
    && typeof snapshot.version === "string" && snapshot.version.trim() !== ""
    && typeof snapshot.appId === "string" && snapshot.appId.trim() !== ""
    && typeof snapshot.appRunning === "boolean"
    && (snapshot.egress === "vultr" || snapshot.egress === "five-store" || snapshot.egress === "direct" || snapshot.egress === "unknown")
    && snapshot.managementReachable === true;
}

export function createLiveManagementClient(input: {
  liveConfig?: unknown;
  approval?: OperatorApproval;
  purpose?: OperatorApproval["purpose"];
  now?: number;
  timeoutMs?: number;
  transport?: ManagementHttpTransport;
}): ManagementExecutor & {kind: ManagementClientKind} {
  const checked = validateOperatorApproval(input.approval, input.purpose ?? "seven-cloud-deploy", input.now ?? Date.now());
  if (!checked.ok) throw new Error(checked.reasons.join("；"));
  const validated = validateLiveManagementConfig(input.liveConfig);
  if (!validated.ok || !validated.config) throw new Error(validated.reasons.join("；"));
  const config = validated.config;
  const transport = input.transport ?? createBlockedRealManagementTransport();
  const timeoutMs = input.timeoutMs ?? 3_000;
  const observeNow = () => Date.now();

  const call = async (hostId: SevenCloudId, path: string, method: "GET" | "POST", body?: unknown) => {
    const endpoint = config.hosts[hostId].managementEndpoint;
    const response = await transport.request({
      url: joinEndpoint(endpoint, path),
      method,
      body,
      timeoutMs,
      redirect: "error",
    });
    if (response.redirected) throw new Error(`${hostId} 管理通道发生重定向，已拒绝`);
    if (response.status < 200 || response.status >= 300) throw new Error(`${hostId} 管理通道状态 ${response.status}`);
    return asRecord(response.body, hostId);
  };

  const assertIdentity = async (hostId: SevenCloudId) => {
    const identity = await call(hostId, "/v1/identity", "GET");
    if (identity.interface !== "prism-mgmt-v1") throw new Error(`${hostId} 服务器接口不受支持`);
    if (identity.hostId !== hostId) throw new Error(`${hostId} 身份不匹配`);
    if (identity.alias !== `cloud-${hostId}`) throw new Error(`${hostId} 别名不匹配`);
  };

  return {
    kind: "live-client",
    async verifyArtifact(version: string) {
      if (version !== config.artifact.version) return {ok: false, reason: "制品版本与配置不一致"};
      const artifact = await transport.request({
        url: config.artifact.source,
        method: "GET",
        timeoutMs,
        redirect: "error",
      });
      if (artifact.redirected) return {ok: false, reason: "制品源发生重定向"};
      if (artifact.status < 200 || artifact.status >= 300) return {ok: false, reason: `制品源状态 ${artifact.status}`};
      const body = asRecord(artifact.body, "artifact");
      if (body.version !== version || body.sha256 !== config.artifact.sha256) {
        return {ok: false, reason: "远端制品摘要或版本不匹配"};
      }
      return {ok: true, sha256: String(body.sha256)};
    },
    async backup(hostId) {
      await assertIdentity(hostId);
      const snapshot = await call(hostId, "/v1/backup", "POST", {hostId});
      if (!isCompleteBackup(snapshot, hostId)) throw new Error(`${hostId} 备份不完整`);
      return snapshot as unknown as VmSnapshot;
    },
    async apply(hostId, version, appId) {
      await assertIdentity(hostId);
      const current = await this.probeAppEgress(hostId);
      if (current.usedDirect || current.egress === "direct") {
        throw new Error(`${hostId} 出口为直连，apply 前拒绝`);
      }
      if (current.egress !== expectedEgressOf(hostId)) {
        throw new Error(`${hostId} 出口错配，apply 前拒绝: ${current.egress}`);
      }
      const verified = await this.verifyArtifact?.(version);
      if (!verified?.ok) throw new Error(verified?.reason ?? "制品未通过校验");
      const staged = await call(hostId, "/v1/stage-install", "POST", {
        hostId, version, appId, sha256: config.artifact.sha256,
      });
      if (staged.staged !== true || staged.version !== version) throw new Error(`${hostId} 分阶段安装响应畸形`);
      if (staged.sha256 !== config.artifact.sha256) throw new Error(`${hostId} 已安装制品摘要不匹配`);
    },
    async probeVersion(hostId): Promise<VersionProbe> {
      await assertIdentity(hostId);
      const probe = await call(hostId, "/v1/version", "GET");
      if (typeof probe.version !== "string" || typeof probe.processRunning !== "boolean" || typeof probe.processId !== "string") {
        throw new Error(`${hostId} 独立进程证据不足`);
      }
      if (probe.processRunning === true && !probe.processId.trim()) {
        throw new Error(`${hostId} 独立进程证据不足`);
      }
      if (probe.version === config.artifact.version && probe.sha256 !== config.artifact.sha256) {
        throw new Error(`${hostId} 已安装制品摘要不匹配`);
      }
      return {hostId, version: probe.version, processRunning: probe.processRunning === true};
    },
    async probeAppEgress(hostId): Promise<AppEgressProbe> {
      await assertIdentity(hostId);
      const probe = await call(hostId, "/v1/egress", "GET");
      if (typeof probe.evidenceId !== "string" || !probe.evidenceId.trim() || typeof probe.observedAt !== "number") {
        throw new Error(`${hostId} 缺少独立出口证据`);
      }
      const observedNow = observeNow();
      if (probe.observedAt > observedNow + 5_000 || observedNow - probe.observedAt > EGRESS_EVIDENCE_MAX_AGE_MS) {
        throw new Error(`${hostId} 出口证据过期`);
      }
      const egress = observedEgress(probe.egress);
      return {
        hostId,
        appId: String(probe.appId ?? ""),
        appRunning: probe.processRunning === true,
        egress,
        usedDirect: egress === "direct" || probe.usedDirect === true,
      };
    },
    async restore(snapshot) {
      await assertIdentity(snapshot.hostId);
      const restored = await call(snapshot.hostId, "/v1/restore", "POST", snapshot);
      if (restored.restored !== true) throw new Error(`${snapshot.hostId} 恢复响应畸形`);
      const version = await this.probeVersion(snapshot.hostId);
      const app = await this.probeAppEgress(snapshot.hostId);
      if (version.version !== snapshot.version || version.processRunning !== snapshot.appRunning || app.appRunning !== snapshot.appRunning || app.egress !== snapshot.egress) {
        throw new Error(`${snapshot.hostId} 恢复后复核失败`);
      }
    },
  };
}

function attachSimulationProcess(child: ChildProcessWithoutNullStreams): Rpc {
  const pending = new Map<number, {resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void}>();
  let nextId = 1;
  const lines = createInterface({input: child.stdout});
  lines.on("line", line => {
    const message = JSON.parse(line) as {id: number; ok: boolean; result?: Record<string, unknown>; error?: string};
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (!message.ok) waiter.reject(new Error(message.error ?? "模拟管理进程失败"));
    else waiter.resolve(message.result ?? {});
  });
  child.on("exit", code => {
    for (const waiter of pending.values()) waiter.reject(new Error(`模拟管理进程退出: ${code}`));
    pending.clear();
  });
  return payload => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, {resolve, reject});
    child.stdin.write(JSON.stringify({id, ...payload}) + "\n");
  });
}

export function createSimulationManagementClient(input: {
  agentScript: string;
  artifact: ArtifactEvidence;
  config: NonsecretDeployConfig;
  approval?: OperatorApproval;
  purpose?: OperatorApproval["purpose"];
  now?: number;
  env?: Record<string, string>;
}): ManagementExecutor & {kind: ManagementClientKind; close: () => void} {
  const checked = validateOperatorApproval(input.approval, input.purpose ?? "seven-cloud-deploy", input.now ?? Date.now());
  if (!checked.ok) throw new Error(checked.reasons.join("；"));
  if (!existsSync(input.artifact.path)) throw new Error("模拟制品不存在");
  const actual = sha256File(input.artifact.path);
  if (actual !== input.artifact.sha256) throw new Error("本地制品校验失败");

  const child = spawn(process.execPath, ["--experimental-strip-types", input.agentScript], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {...process.env, ...input.env, PRISM_SIM_ARTIFACT_SHA256: input.artifact.sha256},
  });
  const rpc = attachSimulationProcess(child);

  return {
    kind: "simulation",
    close() {
      child.stdin.end();
      child.kill();
    },
    async verifyArtifact(version: string) {
      const result = await rpc({op: "verifyArtifact", version, sha256: input.artifact.sha256, path: input.artifact.path});
      if (result.sha256 !== input.artifact.sha256) return {ok: false, reason: "远端制品校验失败"};
      return {ok: true, sha256: String(result.sha256)};
    },
    async backup(hostId) {
      return await rpc({op: "backup", hostId}) as unknown as VmSnapshot;
    },
    async apply(hostId, version, appId) {
      const verified = await this.verifyArtifact?.(version);
      if (!verified?.ok) throw new Error(verified?.reason ?? "制品未通过校验");
      await rpc({op: "stageInstall", hostId, version, appId, sha256: input.artifact.sha256, alias: input.config.hosts[hostId].alias});
    },
    async probeVersion(hostId): Promise<VersionProbe> {
      const result = await rpc({op: "probeVersion", hostId});
      if (typeof result.processRunning !== "boolean") throw new Error(`${hostId} 独立进程证据不足`);
      return {hostId, version: String(result.version ?? ""), processRunning: result.processRunning === true};
    },
    async probeAppEgress(hostId): Promise<AppEgressProbe> {
      const result = await rpc({op: "probeEgress", hostId});
      const egress = observedEgress(result.egress);
      return {
        hostId,
        appId: String(result.appId ?? ""),
        appRunning: result.processRunning === true,
        egress,
        usedDirect: egress === "direct" || result.usedDirect === true,
      };
    },
    async restore(snapshot) {
      await rpc({op: "restore", snapshot});
      const version = await this.probeVersion(snapshot.hostId);
      const app = await this.probeAppEgress(snapshot.hostId);
      if (version.version !== snapshot.version || version.processRunning !== snapshot.appRunning || app.appRunning !== snapshot.appRunning || app.egress !== snapshot.egress) {
        throw new Error(`${snapshot.hostId} 恢复后复核失败`);
      }
    },
  };
}

export function createRejectedFileFixtureExecutor(): ManagementExecutor {
  const reject = async () => {
    throw new Error("文件夹具只能用于 simulation-only，live 模式拒绝");
  };
  return {
    backup: reject,
    apply: reject,
    probeVersion: reject,
    probeAppEgress: reject,
    restore: reject,
  };
}
