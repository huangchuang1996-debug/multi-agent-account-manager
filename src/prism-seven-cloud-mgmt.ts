// Approved management client. Live fails closed without a real interface.
// File fixtures and the independent simulation process are simulation-only.
import {createHash} from "node:crypto";
import {spawn, type ChildProcessWithoutNullStreams} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {
  SEVEN_CLOUD_IDS,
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

type Rpc = (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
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
  if (raw.interface !== "prism-mgmt-v1") reasons.push(MISSING_MANAGEMENT_DEPENDENCY);
  if (!raw.artifact?.version?.trim() || !raw.artifact.sha256?.trim() || !raw.artifact.source?.trim()) {
    reasons.push("缺少远端制品版本、校验和或来源");
  }
  if (raw.artifact?.source && (/^ref:|placeholder|file:|\.json$/i.test(raw.artifact.source) || raw.artifact.source.startsWith("/"))) {
    reasons.push("制品来源不能是文件夹具或占位引用");
  }
  for (const id of SEVEN_CLOUD_IDS) {
    const endpoint = raw.hosts?.[id]?.managementEndpoint?.trim() ?? "";
    if (!endpoint) reasons.push(`缺少云机 ${id} 管理端点`);
    if (endpoint.startsWith("/") || endpoint.startsWith("file:") || endpoint.endsWith(".json")) {
      reasons.push(`云机 ${id} 管理端点不能是文件夹具`);
    }
  }
  if (reasons.length) return {ok: false, reasons};
  return {ok: true, config: raw as LiveManagementConfig, reasons: []};
}

export function createLiveManagementClient(input: {
  liveConfig?: unknown;
  approval?: OperatorApproval;
  purpose?: OperatorApproval["purpose"];
  now?: number;
}): ManagementExecutor {
  const checked = validateOperatorApproval(input.approval, input.purpose ?? "seven-cloud-deploy", input.now ?? Date.now());
  if (!checked.ok) throw new Error(checked.reasons.join("；"));
  const validated = validateLiveManagementConfig(input.liveConfig);
  if (!validated.ok) throw new Error(validated.reasons.join("；"));
  throw new Error(`${MISSING_MANAGEMENT_DEPENDENCY}。真实管理接口尚未接入，live 失败关闭，禁止直连回落`);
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

  const observedEgress = (value: unknown): ObservedEgress => {
    if (value === "vultr" || value === "five-store" || value === "direct" || value === "unknown") return value;
    return "unknown";
  };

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
      if (result.processRunning !== true) throw new Error(`${hostId} 独立进程未运行`);
      return {hostId, version: String(result.version ?? "")};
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
      if (version.version !== snapshot.version || app.appRunning !== snapshot.appRunning || app.egress !== snapshot.egress) {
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
