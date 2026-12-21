// Operator-approved seven-cloud adapter. Dry-run by default. Live I/O only through an injected management executor.
import {
  OVERSEAS_CLOUD_IDS,
  SEVEN_CLOUD_IDS,
  isSevenCloudId,
  regionOf,
  type SevenCloudId,
} from "./prism-seven-cloud-deploy.ts";

export const NONSECRET_SCHEMA = "prism-seven-cloud-v2";
export const BACKUP_SCHEMA = "prism-seven-cloud-backup-v1";
export const DEPLOY_STAGES: SevenCloudId[][] = [["01"], ["02", "03"], ["04", "05"], ["10", "11"]];

export type ExpectedEgress = "vultr" | "five-store";
export type ObservedEgress = ExpectedEgress | "direct" | "unknown";

export type NonsecretHostConfig = {
  region: "domestic" | "overseas";
  alias: string;
  desiredVersion: string;
  appId: string;
  expectedEgress: ExpectedEgress;
};

export type NonsecretDeployConfig = {
  schema: typeof NONSECRET_SCHEMA;
  allowDirectFallback: boolean;
  exits: {
    overseas: {kind: "vultr"; name: string};
    domestic: {kind: "five-store"; name: string};
    management: {kind: "management"; name: string};
  };
  hosts: Record<SevenCloudId, NonsecretHostConfig>;
};

export type OperatorApproval = {
  approved: boolean;
  operator: string;
  purpose: "seven-cloud-deploy" | "seven-cloud-rollback";
  hosts: string[];
  issuedAt: number;
  expiresAt: number;
};

export type VmSnapshot = {
  hostId: SevenCloudId;
  version: string;
  appId: string;
  appRunning: boolean;
  egress: ObservedEgress;
  managementReachable: boolean;
};

export type BackupManifest = {
  schema: typeof BACKUP_SCHEMA;
  createdAt: number;
  hosts: VmSnapshot[];
};

export type VersionProbe = {hostId: SevenCloudId; version: string; processRunning: boolean};
export type AppEgressProbe = {
  hostId: SevenCloudId;
  appId: string;
  appRunning: boolean;
  egress: ObservedEgress;
  usedDirect: boolean;
};

export type ManagementExecutor = {
  kind?: "live-client" | "simulation";
  verifyArtifact?(version: string): Promise<{ok: boolean; sha256?: string; reason?: string}>;
  backup(hostId: SevenCloudId): Promise<VmSnapshot>;
  apply(hostId: SevenCloudId, version: string, appId: string): Promise<void>;
  probeVersion(hostId: SevenCloudId): Promise<VersionProbe>;
  probeAppEgress(hostId: SevenCloudId): Promise<AppEgressProbe>;
  restore(snapshot: VmSnapshot): Promise<void>;
  close?(): void;
};

export interface SevenCloudTransport {
  kind: "offline" | "live";
  backup(hostId: SevenCloudId): Promise<VmSnapshot>;
  apply(hostId: SevenCloudId, version: string, appId: string): Promise<void>;
  probeVersion(hostId: SevenCloudId): Promise<VersionProbe>;
  probeAppEgress(hostId: SevenCloudId): Promise<AppEgressProbe>;
  restore(snapshot: VmSnapshot): Promise<void>;
}

export type StageResult = {
  stage: number;
  hosts: SevenCloudId[];
  backups: VmSnapshot[];
  probes: {hostId: SevenCloudId; version: VersionProbe; app: AppEgressProbe}[];
};

export type AdapterResult = {
  ok: boolean;
  dryRun: boolean;
  applied: SevenCloudId[];
  rolledBack: SevenCloudId[];
  rollbackVerified: boolean;
  stages: StageResult[];
  reasons: string[];
  backups?: VmSnapshot[];
};

export type HealthReport = {
  ok: boolean;
  synthetic: boolean;
  label: string;
  probes: {hostId: SevenCloudId; version: VersionProbe; app: AppEgressProbe}[];
  reasons: string[];
};

const SECRET_PATTERN = /(password|secret|token|api[_-]?key|BEGIN [A-Z ]*PRIVATE|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|:\/\/[^/\s]+:[^/\s]+@)/i;
const PLACEHOLDER_PATTERN = /^ref:|placeholder|synthetic/i;

export function defaultNonsecretConfig(): NonsecretDeployConfig {
  const hosts = {} as NonsecretDeployConfig["hosts"];
  for (const id of SEVEN_CLOUD_IDS) {
    const overseas = regionOf(id) === "overseas";
    hosts[id] = {
      region: overseas ? "overseas" : "domestic",
      alias: `cloud-${id}`,
      desiredVersion: "pkg-e04-2",
      appId: "prism-cloud-agent",
      expectedEgress: overseas ? "vultr" : "five-store",
    };
  }
  return {
    schema: NONSECRET_SCHEMA,
    allowDirectFallback: false,
    exits: {
      overseas: {kind: "vultr", name: "existing-vultr"},
      domestic: {kind: "five-store", name: "five-store-egress"},
      management: {kind: "management", name: "mgmt-independent"},
    },
    hosts,
  };
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach(item => collectStrings(item, out));
  else if (value && typeof value === "object") Object.values(value).forEach(item => collectStrings(item, out));
  return out;
}

export function isPlaceholderConfig(value: unknown): boolean {
  return collectStrings(value).some(item => PLACEHOLDER_PATTERN.test(item));
}

export function validateNonsecretConfig(value: unknown): {ok: boolean; config?: NonsecretDeployConfig; reasons: string[]} {
  const reasons: string[] = [];
  if (!value || typeof value !== "object") return {ok: false, reasons: ["配置必须是对象"]};
  const raw = value as Partial<NonsecretDeployConfig> & {vultrExitRef?: string};
  if (isPlaceholderConfig(raw) || raw.vultrExitRef) reasons.push("占位配置不能部署");
  for (const text of collectStrings(raw)) {
    if (SECRET_PATTERN.test(text)) reasons.push(`配置含凭据或带密地址: ${text}`);
    if (/^https?:\/\//i.test(text) || /^socks5?:\/\//i.test(text)) reasons.push(`配置不得包含真实网络地址: ${text}`);
  }
  if (raw.schema !== NONSECRET_SCHEMA) reasons.push("配置 schema 必须是 prism-seven-cloud-v2");
  if (raw.allowDirectFallback) reasons.push("禁止配置直连回落");
  if (raw.exits?.overseas?.kind !== "vultr" || !raw.exits.overseas.name?.trim()) reasons.push("境外出口必须是已有 Vultr 非密名称");
  if (raw.exits?.domestic?.kind !== "five-store" || !raw.exits.domestic.name?.trim()) reasons.push("境内出口必须是五店机非密名称");
  if (raw.exits?.management?.kind !== "management" || !raw.exits.management.name?.trim()) reasons.push("管理通道必须独立命名");
  if (raw.exits && (raw.exits.management.name === raw.exits.overseas.name || raw.exits.management.name === raw.exits.domestic.name)) {
    reasons.push("管理通道不得与业务出口同名");
  }
  if (raw.exits && raw.exits.overseas.name === raw.exits.domestic.name) reasons.push("境内外出口名称不得相同");
  for (const id of SEVEN_CLOUD_IDS) {
    const host = raw.hosts?.[id];
    if (!host) {
      reasons.push(`缺少云机 ${id}`);
      continue;
    }
    if (host.region !== regionOf(id)) reasons.push(`云机 ${id} 区域与编排不一致`);
    if (!host.alias?.trim() || !host.desiredVersion?.trim() || !host.appId?.trim()) reasons.push(`云机 ${id} 缺少别名、版本或应用`);
    const expected: ExpectedEgress = (OVERSEAS_CLOUD_IDS as readonly string[]).includes(id) ? "vultr" : "five-store";
    if (host.expectedEgress !== expected) reasons.push(`云机 ${id} 业务出口必须是 ${expected}`);
  }
  if (reasons.length) return {ok: false, reasons};
  return {ok: true, config: raw as NonsecretDeployConfig, reasons: []};
}

export function validateOperatorApproval(
  approval: OperatorApproval | undefined,
  purpose: OperatorApproval["purpose"],
  now: number,
): {ok: boolean; reasons: string[]} {
  const reasons: string[] = [];
  if (!approval?.approved) reasons.push("缺少操作员批准");
  if (!approval?.operator?.trim()) reasons.push("批准缺少操作员标识");
  if (approval && approval.purpose !== purpose) reasons.push("批准用途不匹配");
  if (approval && (!Number.isFinite(approval.expiresAt) || approval.expiresAt <= now)) reasons.push("批准已过期");
  if (approval && (!Number.isFinite(approval.issuedAt) || approval.issuedAt > now)) reasons.push("批准时间无效");
  const hosts = new Set((approval?.hosts ?? []).filter(isSevenCloudId));
  for (const id of SEVEN_CLOUD_IDS) {
    if (!hosts.has(id)) reasons.push(`批准未覆盖云机 ${id}`);
  }
  return {ok: reasons.length === 0, reasons};
}

function isObservedEgress(value: unknown): value is ObservedEgress {
  return value === "vultr" || value === "five-store" || value === "direct" || value === "unknown";
}

export function validateBackupManifest(value: unknown): {ok: boolean; manifest?: BackupManifest; reasons: string[]} {
  const reasons: string[] = [];
  if (!value || typeof value !== "object") return {ok: false, reasons: ["备份清单必须是对象"]};
  const raw = value as Partial<BackupManifest>;
  if (raw.schema !== BACKUP_SCHEMA) reasons.push("备份清单 schema 必须是 prism-seven-cloud-backup-v1");
  if (!Number.isFinite(raw.createdAt)) reasons.push("备份清单缺少时间");
  if (!Array.isArray(raw.hosts) || raw.hosts.length === 0) reasons.push("备份清单缺少主机快照");
  const seen = new Set<string>();
  for (const snapshot of raw.hosts ?? []) {
    if (!snapshot || !isSevenCloudId(snapshot.hostId)) {
      reasons.push("备份快照主机无效");
      continue;
    }
    if (seen.has(snapshot.hostId)) reasons.push(`备份快照重复: ${snapshot.hostId}`);
    seen.add(snapshot.hostId);
    if (!snapshot.version?.trim() || !snapshot.appId?.trim()) reasons.push(`${snapshot.hostId} 备份缺少版本或应用`);
    if (typeof snapshot.appRunning !== "boolean") reasons.push(`${snapshot.hostId} 备份缺少应用状态`);
    if (!isObservedEgress(snapshot.egress)) reasons.push(`${snapshot.hostId} 备份出口无效`);
    for (const text of collectStrings(snapshot)) {
      if (SECRET_PATTERN.test(text)) reasons.push(`备份含凭据: ${snapshot.hostId}`);
    }
  }
  if (reasons.length) return {ok: false, reasons};
  return {ok: true, manifest: raw as BackupManifest, reasons: []};
}

export function evaluateHealthProbes(
  config: NonsecretDeployConfig,
  probes: {hostId: SevenCloudId; version: VersionProbe; app: AppEgressProbe}[],
  synthetic: boolean,
): HealthReport {
  const reasons: string[] = [];
  if (probes.length !== SEVEN_CLOUD_IDS.length) reasons.push("健康检查未覆盖七云");
  for (const id of SEVEN_CLOUD_IDS) {
    const probe = probes.find(item => item.hostId === id);
    const host = config.hosts[id];
    if (!probe) {
      reasons.push(`${id} 缺少探针`);
      continue;
    }
    if (probe.version.version !== host.desiredVersion) reasons.push(`${id} 版本不匹配: ${probe.version.version}`);
    if (probe.version.processRunning !== true) reasons.push(`${id} 版本探针显示进程未运行`);
    if (probe.app.appId !== host.appId || !probe.app.appRunning) reasons.push(`${id} 应用不匹配`);
    if (probe.version.processRunning !== probe.app.appRunning) reasons.push(`${id} 版本与出口进程状态不一致`);
    if (probe.app.usedDirect || probe.app.egress === "direct") reasons.push(`${id} 检测到直连`);
    if (probe.app.egress !== host.expectedEgress) reasons.push(`${id} 出口不匹配: ${probe.app.egress}`);
  }
  return {
    ok: reasons.length === 0,
    synthetic,
    label: synthetic ? "offline-synthetic" : "management-channel",
    probes,
    reasons,
  };
}

function wrapExecutor(kind: "offline" | "live", executor: ManagementExecutor): SevenCloudTransport {
  return {
    kind,
    backup: hostId => executor.backup(hostId),
    apply: (hostId, version, appId) => executor.apply(hostId, version, appId),
    probeVersion: hostId => executor.probeVersion(hostId),
    probeAppEgress: hostId => executor.probeAppEgress(hostId),
    restore: snapshot => executor.restore(snapshot),
  };
}

export function createOfflineTransport(
  initial: Partial<Record<SevenCloudId, Partial<VmSnapshot>>> = {},
  hooks: {
    failApplyHost?: SevenCloudId;
    mutateThenThrowHost?: SevenCloudId;
    failVersionHost?: SevenCloudId;
    forceDirectHost?: SevenCloudId;
    failRestoreHost?: SevenCloudId;
  } = {},
): SevenCloudTransport {
  const vms = {} as Record<SevenCloudId, VmSnapshot>;
  for (const id of SEVEN_CLOUD_IDS) {
    const overseas = regionOf(id) === "overseas";
    vms[id] = {
      hostId: id,
      version: "pkg-e04-0",
      appId: "prism-cloud-agent",
      appRunning: true,
      egress: overseas ? "vultr" : "five-store",
      managementReachable: true,
      ...initial[id],
    };
  }
  const executor: ManagementExecutor = {
    async backup(hostId) {
      return {...vms[hostId]};
    },
    async apply(hostId, version, appId) {
      if (!vms[hostId].managementReachable) throw new Error(`${hostId} 管理通道不可达，禁止直连回落`);
      if (hooks.failApplyHost === hostId) throw new Error(`${hostId} 离线 apply 失败`);
      vms[hostId] = {
        ...vms[hostId],
        version: hooks.failVersionHost === hostId ? "pkg-mismatch" : version,
        appId,
        appRunning: true,
        egress: hooks.forceDirectHost === hostId ? "direct" : (regionOf(hostId) === "overseas" ? "vultr" : "five-store"),
      };
      if (hooks.mutateThenThrowHost === hostId) throw new Error(`${hostId} 已写入后失败`);
    },
    async probeVersion(hostId) {
      if (!vms[hostId].managementReachable) throw new Error(`${hostId} 管理通道不可达，禁止直连回落`);
      return {hostId, version: vms[hostId].version, processRunning: vms[hostId].appRunning};
    },
    async probeAppEgress(hostId) {
      if (!vms[hostId].managementReachable) throw new Error(`${hostId} 管理通道不可达，禁止直连回落`);
      const vm = vms[hostId];
      return {hostId, appId: vm.appId, appRunning: vm.appRunning, egress: vm.egress, usedDirect: vm.egress === "direct"};
    },
    async restore(snapshot) {
      if (hooks.failRestoreHost === snapshot.hostId) throw new Error(`${snapshot.hostId} 回滚恢复失败`);
      vms[snapshot.hostId] = {...snapshot};
    },
  };
  return wrapExecutor("offline", executor);
}

export function createLiveTransport(input: {
  approval?: OperatorApproval;
  config: NonsecretDeployConfig;
  executor?: ManagementExecutor;
  now?: number;
  purpose?: OperatorApproval["purpose"];
}): SevenCloudTransport {
  const checked = validateOperatorApproval(input.approval, input.purpose ?? "seven-cloud-deploy", input.now ?? Date.now());
  if (!checked.ok) {
    throw new Error(checked.reasons.join("；"));
  }
  if (input.config.allowDirectFallback) {
    throw new Error("禁止直连回落");
  }
  const executor = input.executor;
  if (!executor) {
    throw new Error("live 传输必须接入已批准管理通道执行器，禁止直连回落");
  }
  if (executor.kind === "simulation") {
    throw new Error("模拟管理进程只能用于 simulation-only，live 模式拒绝");
  }
  return wrapExecutor("live", executor);
}

function probeFailure(
  hostId: SevenCloudId,
  desiredVersion: string,
  expectedApp: string,
  expectedEgress: ExpectedEgress,
  version: VersionProbe,
  app: AppEgressProbe,
): string | undefined {
  if (version.version !== desiredVersion) return `${hostId} 版本探针失败: ${version.version}`;
  if (version.processRunning !== true) return `${hostId} 版本探针显示进程未运行`;
  if (app.appId !== expectedApp || !app.appRunning) return `${hostId} 应用探针失败`;
  if (version.processRunning !== app.appRunning) return `${hostId} 版本与出口进程状态不一致`;
  if (app.usedDirect || app.egress === "direct") return `${hostId} 检测到直连，禁止回落`;
  if (app.egress !== expectedEgress) return `${hostId} 出口探针失败: ${app.egress}`;
  return undefined;
}

async function verifyRestored(transport: SevenCloudTransport, snapshot: VmSnapshot): Promise<string | undefined> {
  const version = await transport.probeVersion(snapshot.hostId);
  const app = await transport.probeAppEgress(snapshot.hostId);
  if (version.version !== snapshot.version) return `${snapshot.hostId} 回滚后版本未恢复`;
  if (version.processRunning !== snapshot.appRunning) return `${snapshot.hostId} 回滚后版本进程状态未恢复`;
  if (app.appId !== snapshot.appId || app.appRunning !== snapshot.appRunning) return `${snapshot.hostId} 回滚后应用未恢复`;
  if (version.processRunning !== app.appRunning) return `${snapshot.hostId} 回滚后进程状态不一致`;
  if (app.egress !== snapshot.egress) return `${snapshot.hostId} 回滚后出口未恢复`;
  return undefined;
}

export async function runApprovedDeploy(input: {
  config: unknown;
  transport: SevenCloudTransport;
  approval?: OperatorApproval;
  dryRun?: boolean;
  now?: number;
  purpose?: OperatorApproval["purpose"];
  persistBackup?: (manifest: BackupManifest) => void | Promise<void>;
}): Promise<AdapterResult> {
  const dryRun = input.dryRun !== false;
  const now = input.now ?? Date.now();
  const empty: AdapterResult = {ok: false, dryRun, applied: [], rolledBack: [], rollbackVerified: false, stages: [], reasons: []};
  const validated = validateNonsecretConfig(input.config);
  if (!validated.ok || !validated.config) return {...empty, reasons: validated.reasons};
  const config = validated.config;
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      applied: [],
      rolledBack: [],
      rollbackVerified: false,
      stages: DEPLOY_STAGES.map((hosts, index) => ({stage: index + 1, hosts, backups: [], probes: []})),
      reasons: ["dry-run：未改任何主机状态"],
    };
  }
  const approval = validateOperatorApproval(input.approval, input.purpose ?? "seven-cloud-deploy", now);
  if (!approval.ok) return {...empty, reasons: approval.reasons};

  const applied: SevenCloudId[] = [];
  const mutating: SevenCloudId[] = [];
  const backups = new Map<SevenCloudId, VmSnapshot>();
  const stages: StageResult[] = [];
  const reasons: string[] = [];

  const persist = async () => {
    if (!input.persistBackup) return;
    await input.persistBackup({
      schema: BACKUP_SCHEMA,
      createdAt: now,
      hosts: [...backups.values()],
    });
  };

  const rollbackAll = async () => {
    const rolledBack: SevenCloudId[] = [];
    const verifyReasons: string[] = [];
    for (const hostId of [...mutating].reverse()) {
      const snapshot = backups.get(hostId);
      if (!snapshot) {
        verifyReasons.push(`${hostId} 缺少备份，无法回滚`);
        continue;
      }
      try {
        await input.transport.restore(snapshot);
        const mismatch = await verifyRestored(input.transport, snapshot);
        if (mismatch) verifyReasons.push(mismatch);
        else rolledBack.push(hostId);
      } catch (error) {
        verifyReasons.push(error instanceof Error ? error.message : String(error));
      }
    }
    return {rolledBack, rollbackVerified: verifyReasons.length === 0 && rolledBack.length === mutating.length, verifyReasons};
  };

  try {
    for (let index = 0; index < DEPLOY_STAGES.length; index++) {
      const hosts = DEPLOY_STAGES[index];
      const stage: StageResult = {stage: index + 1, hosts, backups: [], probes: []};
      for (const hostId of hosts) {
        const host = config.hosts[hostId];
        const snapshot = await input.transport.backup(hostId);
        backups.set(hostId, snapshot);
        stage.backups.push(snapshot);
        await persist();
        if (snapshot.version === host.desiredVersion) {
          const version = await input.transport.probeVersion(hostId);
          const app = await input.transport.probeAppEgress(hostId);
          const failed = probeFailure(hostId, host.desiredVersion, host.appId, host.expectedEgress, version, app);
          if (failed) throw new Error(failed);
          stage.probes.push({hostId, version, app});
          continue;
        }
        mutating.push(hostId);
        await input.transport.apply(hostId, host.desiredVersion, host.appId);
        applied.push(hostId);
        const version = await input.transport.probeVersion(hostId);
        const app = await input.transport.probeAppEgress(hostId);
        stage.probes.push({hostId, version, app});
        const failed = probeFailure(hostId, host.desiredVersion, host.appId, host.expectedEgress, version, app);
        if (failed) throw new Error(failed);
      }
      stages.push(stage);
    }
    return {ok: true, dryRun: false, applied, rolledBack: [], rollbackVerified: false, stages, reasons: [], backups: [...backups.values()]};
  } catch (error) {
    reasons.push(error instanceof Error ? error.message : String(error));
    const rolled = await rollbackAll();
    reasons.push(...rolled.verifyReasons);
    if (!rolled.rollbackVerified) reasons.push("失败后回滚未通过复核");
    return {
      ok: false,
      dryRun: false,
      applied,
      rolledBack: rolled.rolledBack,
      rollbackVerified: rolled.rollbackVerified,
      stages,
      reasons,
      backups: [...backups.values()],
    };
  }
}

export async function runApprovedRollback(input: {
  config: unknown;
  transport: SevenCloudTransport;
  backups: VmSnapshot[];
  approval?: OperatorApproval;
  dryRun?: boolean;
  now?: number;
}): Promise<AdapterResult> {
  const dryRun = input.dryRun !== false;
  const empty: AdapterResult = {ok: false, dryRun, applied: [], rolledBack: [], rollbackVerified: false, stages: [], reasons: []};
  const validated = validateNonsecretConfig(input.config);
  if (!validated.ok) return {...empty, reasons: validated.reasons};
  const manifest = validateBackupManifest({schema: BACKUP_SCHEMA, createdAt: input.now ?? Date.now(), hosts: input.backups});
  if (!manifest.ok) return {...empty, reasons: manifest.reasons};
  if (dryRun) return {...empty, ok: true, reasons: ["dry-run：未改任何主机状态"]};
  const approval = validateOperatorApproval(input.approval, "seven-cloud-rollback", input.now ?? Date.now());
  if (!approval.ok) return {...empty, reasons: approval.reasons};
  const rolledBack: SevenCloudId[] = [];
  const reasons: string[] = [];
  for (const snapshot of [...input.backups].reverse()) {
    try {
      await input.transport.restore(snapshot);
      const mismatch = await verifyRestored(input.transport, snapshot);
      if (mismatch) reasons.push(mismatch);
      else rolledBack.push(snapshot.hostId);
    } catch (error) {
      reasons.push(error instanceof Error ? error.message : String(error));
    }
  }
  const rollbackVerified = reasons.length === 0 && rolledBack.length === input.backups.length;
  return {ok: rollbackVerified, dryRun: false, applied: [], rolledBack, rollbackVerified, stages: [], reasons};
}
