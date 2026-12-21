// Approved independent management channel. File-backed for offline/operator use. Never falls back to direct.
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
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

export type ManagementChannelManifest = {
  name: string;
  allowDirectFallback: boolean;
};

function hostPath(root: string, alias: string) {
  return join(root, "hosts", `${alias}.json`);
}

function readJson(path: string) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path: string, value: unknown) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

export function seedManagementRoot(root: string, config: NonsecretDeployConfig, versions: Partial<Record<SevenCloudId, string>> = {}) {
  mkdirSync(join(root, "hosts"), {recursive: true});
  writeJson(join(root, "channel.json"), {
    name: config.exits.management.name,
    allowDirectFallback: false,
  } satisfies ManagementChannelManifest);
  for (const id of SEVEN_CLOUD_IDS) {
    const host = config.hosts[id];
    const snapshot: VmSnapshot = {
      hostId: id,
      version: versions[id] ?? "pkg-e04-0",
      appId: host.appId,
      appRunning: true,
      egress: host.expectedEgress,
      managementReachable: true,
    };
    writeJson(hostPath(root, host.alias), snapshot);
  }
}

export function createApprovedManagementExecutor(input: {
  root: string;
  config: NonsecretDeployConfig;
  approval?: OperatorApproval;
  purpose?: OperatorApproval["purpose"];
  now?: number;
}): ManagementExecutor {
  const checked = validateOperatorApproval(input.approval, input.purpose ?? "seven-cloud-deploy", input.now ?? Date.now());
  if (!checked.ok) throw new Error(checked.reasons.join("；"));
  if (input.config.allowDirectFallback) throw new Error("禁止直连回落");
  const channel = readJson(join(input.root, "channel.json")) as ManagementChannelManifest;
  if (channel.allowDirectFallback) throw new Error("管理通道禁止直连回落");
  if (channel.name !== input.config.exits.management.name) {
    throw new Error("管理通道名称与已批准配置不一致，禁止改走其他出口");
  }

  const load = (hostId: SevenCloudId): VmSnapshot => {
    const alias = input.config.hosts[hostId].alias;
    try {
      const snapshot = readJson(hostPath(input.root, alias)) as VmSnapshot;
      if (snapshot.hostId !== hostId) throw new Error(`${hostId} 管理快照主机不一致`);
      if (!snapshot.managementReachable) throw new Error(`${hostId} 管理通道不可达，禁止直连回落`);
      return snapshot;
    } catch (error) {
      if (error instanceof Error && /管理|禁止直连|不一致/.test(error.message)) throw error;
      throw new Error(`${hostId} 管理通道不可达，禁止直连回落`);
    }
  };

  const save = (snapshot: VmSnapshot) => {
    const alias = input.config.hosts[snapshot.hostId].alias;
    writeJson(hostPath(input.root, alias), snapshot);
  };

  return {
    async backup(hostId) {
      return {...load(hostId)};
    },
    async apply(hostId, version, appId) {
      const current = load(hostId);
      save({
        ...current,
        version,
        appId,
        appRunning: true,
        egress: regionOf(hostId) === "overseas" ? "vultr" : "five-store",
      });
    },
    async probeVersion(hostId): Promise<VersionProbe> {
      return {hostId, version: load(hostId).version};
    },
    async probeAppEgress(hostId): Promise<AppEgressProbe> {
      const vm = load(hostId);
      const egress = vm.egress as ObservedEgress;
      return {hostId, appId: vm.appId, appRunning: vm.appRunning, egress, usedDirect: egress === "direct"};
    },
    async restore(snapshot) {
      load(snapshot.hostId);
      save({...snapshot, managementReachable: true});
    },
  };
}
