// Seven-cloud deploy orchestration. Default dry-run, placeholder refs only, no live network.
export const SEVEN_CLOUD_IDS = ["01", "02", "03", "04", "05", "10", "11"] as const;
export type SevenCloudId = (typeof SEVEN_CLOUD_IDS)[number];

export const DOMESTIC_CLOUD_IDS = ["01", "02", "03", "04", "05"] as const;
export const OVERSEAS_CLOUD_IDS = ["10", "11"] as const;
export const FIVE_DESKTOP_IDS = ["desktop-01", "desktop-02", "desktop-03", "desktop-04", "desktop-05"] as const;

export const PLACEHOLDER_VULTR_EXIT = "ref:vultr-exit";
export const PLACEHOLDER_FIVE_STORE_EXIT = "ref:five-store-exit";
export const PLACEHOLDER_MGMT_CHANNEL = "ref:mgmt-channel";

export type ExitKind = "vultr" | "five-store";
export type ChannelKind = "business" | "management";

export type PlaceholderConfig = {
  vultrExitRef: string;
  fiveStoreExitRef: string;
  managementChannelRef: string;
  allowDirectFallback?: boolean;
  hosts: Record<SevenCloudId, {region: "domestic" | "overseas"; desiredVersion: string}>;
};

export type HostRuntime = {
  id: SevenCloudId;
  version: string;
  previousVersion?: string;
  healthy: boolean;
  generation: number;
};

export type DeployState = {
  hosts: Record<SevenCloudId, HostRuntime>;
  history: {at: number; action: string; hostId: SevenCloudId; version: string; dryRun: boolean}[];
};

export type ExitResolution = {
  ok: boolean;
  hostId: SevenCloudId;
  channel: ChannelKind;
  exit: ExitKind | "management";
  ref: string;
  silentDirect: false;
  reason: string;
};

const SECRET_PATTERN = /(password|secret|token|api[_-]?key|BEGIN [A-Z ]*PRIVATE|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,})/i;

export function isSevenCloudId(value: string): value is SevenCloudId {
  return (SEVEN_CLOUD_IDS as readonly string[]).includes(value);
}

export function regionOf(hostId: SevenCloudId): "domestic" | "overseas" {
  return (OVERSEAS_CLOUD_IDS as readonly string[]).includes(hostId) ? "overseas" : "domestic";
}

export function defaultPlaceholderConfig(): PlaceholderConfig {
  const hosts = {} as PlaceholderConfig["hosts"];
  for (const id of SEVEN_CLOUD_IDS) {
    hosts[id] = {region: regionOf(id), desiredVersion: "pkg-e04-1"};
  }
  return {
    vultrExitRef: PLACEHOLDER_VULTR_EXIT,
    fiveStoreExitRef: PLACEHOLDER_FIVE_STORE_EXIT,
    managementChannelRef: PLACEHOLDER_MGMT_CHANNEL,
    allowDirectFallback: false,
    hosts,
  };
}

export function emptyDeployState(version = "pkg-e04-0"): DeployState {
  const hosts = {} as DeployState["hosts"];
  for (const id of SEVEN_CLOUD_IDS) {
    hosts[id] = {id, version, healthy: true, generation: 1};
  }
  return {hosts, history: []};
}

function looksLikeSecret(value: string) {
  return SECRET_PATTERN.test(value) || (!value.startsWith("ref:") && /:\/\//.test(value));
}

export function validatePlaceholderConfig(config: PlaceholderConfig): {ok: boolean; reasons: string[]} {
  const reasons: string[] = [];
  const refs = [config.vultrExitRef, config.fiveStoreExitRef, config.managementChannelRef];
  for (const ref of refs) {
    if (!ref.startsWith("ref:")) reasons.push(`配置必须是占位引用: ${ref}`);
    if (looksLikeSecret(ref)) reasons.push(`配置疑似凭据或真实地址: ${ref}`);
  }
  if (config.vultrExitRef === config.fiveStoreExitRef) reasons.push("境内外出口引用不得相同");
  if (config.managementChannelRef === config.vultrExitRef || config.managementChannelRef === config.fiveStoreExitRef) {
    reasons.push("管理通道必须独立于业务出口");
  }
  if (config.allowDirectFallback) reasons.push("禁止配置静默直连回落");
  for (const id of SEVEN_CLOUD_IDS) {
    const host = config.hosts[id];
    if (!host) {
      reasons.push(`缺少云机 ${id}`);
      continue;
    }
    if (host.region !== regionOf(id)) reasons.push(`云机 ${id} 区域与编排不一致`);
    if (!host.desiredVersion.trim()) reasons.push(`云机 ${id} 缺少目标版本`);
  }
  return {ok: reasons.length === 0, reasons};
}

export function resolveBusinessExit(
  hostId: SevenCloudId,
  config: PlaceholderConfig,
  health: {vultrUp: boolean; fiveStoreUp: boolean},
): ExitResolution {
  const overseas = regionOf(hostId) === "overseas";
  const exit: ExitKind = overseas ? "vultr" : "five-store";
  const ref = overseas ? config.vultrExitRef : config.fiveStoreExitRef;
  const up = overseas ? health.vultrUp : health.fiveStoreUp;
  if (!up) {
    return {
      ok: false,
      hostId,
      channel: "business",
      exit,
      ref,
      silentDirect: false,
      reason: overseas ? "Vultr 出口不可用，禁止静默直连" : "五店机出口不可用，禁止静默直连",
    };
  }
  return {
    ok: true,
    hostId,
    channel: "business",
    exit,
    ref,
    silentDirect: false,
    reason: overseas ? "境外业务走已有 Vultr" : "境内业务走五店机出口",
  };
}

export function resolveManagementChannel(hostId: SevenCloudId, config: PlaceholderConfig): ExitResolution {
  return {
    ok: true,
    hostId,
    channel: "management",
    exit: "management",
    ref: config.managementChannelRef,
    silentDirect: false,
    reason: "管理通道独立，不与业务出口混用",
  };
}

export function precheckDeploy(config: PlaceholderConfig, health: {vultrUp: boolean; fiveStoreUp: boolean}) {
  const validated = validatePlaceholderConfig(config);
  const exits = SEVEN_CLOUD_IDS.map(id => resolveBusinessExit(id, config, health));
  const management = SEVEN_CLOUD_IDS.map(id => resolveManagementChannel(id, config));
  const reasons = [...validated.reasons];
  for (const exit of exits) {
    if (!exit.ok) reasons.push(`${exit.hostId}: ${exit.reason}`);
  }
  return {
    ok: reasons.length === 0,
    dryRunDefault: true,
    reasons,
    exits,
    management,
  };
}

export type DeployPlanStep = {
  hostId: SevenCloudId;
  fromVersion: string;
  toVersion: string;
  action: "skip" | "upgrade";
  batch: number;
};

export function planDeploy(config: PlaceholderConfig, state: DeployState): DeployPlanStep[] {
  return SEVEN_CLOUD_IDS.map((hostId, index) => {
    const current = state.hosts[hostId];
    const toVersion = config.hosts[hostId].desiredVersion;
    return {
      hostId,
      fromVersion: current.version,
      toVersion,
      action: current.version === toVersion ? "skip" : "upgrade",
      batch: Math.floor(index / 2) + 1,
    };
  });
}

export function applyDeploy(input: {
  config: PlaceholderConfig;
  state: DeployState;
  health: {vultrUp: boolean; fiveStoreUp: boolean};
  dryRun?: boolean;
  now?: number;
}): {ok: boolean; dryRun: boolean; state: DeployState; plan: DeployPlanStep[]; reasons: string[]} {
  const dryRun = input.dryRun !== false;
  const pre = precheckDeploy(input.config, input.health);
  const plan = planDeploy(input.config, input.state);
  if (!pre.ok) return {ok: false, dryRun, state: input.state, plan, reasons: pre.reasons};
  if (dryRun) return {ok: true, dryRun: true, state: input.state, plan, reasons: ["dry-run：未改任何主机状态"]};
  const next: DeployState = {
    hosts: {...input.state.hosts},
    history: [...input.state.history],
  };
  const now = input.now ?? 0;
  for (const step of plan) {
    const current = next.hosts[step.hostId];
    if (step.action === "skip") {
      next.history.push({at: now, action: "skip", hostId: step.hostId, version: current.version, dryRun: false});
      continue;
    }
    next.hosts[step.hostId] = {
      ...current,
      previousVersion: current.version,
      version: step.toVersion,
      generation: current.generation + 1,
      healthy: true,
    };
    next.history.push({at: now, action: "upgrade", hostId: step.hostId, version: step.toVersion, dryRun: false});
  }
  return {ok: true, dryRun: false, state: next, plan, reasons: []};
}

export function batchHealthCheck(state: DeployState, batchSize = 2) {
  const batches: {batch: number; hosts: {id: SevenCloudId; healthy: boolean; version: string}[]}[] = [];
  for (let i = 0; i < SEVEN_CLOUD_IDS.length; i += batchSize) {
    const slice = SEVEN_CLOUD_IDS.slice(i, i + batchSize);
    batches.push({
      batch: batches.length + 1,
      hosts: slice.map(id => ({id, healthy: state.hosts[id].healthy, version: state.hosts[id].version})),
    });
  }
  const unhealthy = SEVEN_CLOUD_IDS.filter(id => !state.hosts[id].healthy);
  return {ok: unhealthy.length === 0, batches, unhealthy};
}

export function rollbackDeploy(input: {
  state: DeployState;
  hostIds?: SevenCloudId[];
  dryRun?: boolean;
  now?: number;
}): {ok: boolean; dryRun: boolean; state: DeployState; rolledBack: SevenCloudId[]; reasons: string[]} {
  const dryRun = input.dryRun !== false;
  const targets = input.hostIds ?? [...SEVEN_CLOUD_IDS];
  const missing = targets.filter(id => !input.state.hosts[id].previousVersion);
  if (missing.length) {
    return {ok: false, dryRun, state: input.state, rolledBack: [], reasons: missing.map(id => `${id} 没有可回滚版本`)};
  }
  if (dryRun) {
    return {ok: true, dryRun: true, state: input.state, rolledBack: targets, reasons: ["dry-run：未改任何主机状态"]};
  }
  const next: DeployState = {hosts: {...input.state.hosts}, history: [...input.state.history]};
  const now = input.now ?? 0;
  for (const id of targets) {
    const current = next.hosts[id];
    const previous = current.previousVersion!;
    next.hosts[id] = {
      ...current,
      version: previous,
      previousVersion: current.version,
      generation: current.generation + 1,
      healthy: true,
    };
    next.history.push({at: now, action: "rollback", hostId: id, version: previous, dryRun: false});
  }
  return {ok: true, dryRun: false, state: next, rolledBack: targets, reasons: []};
}

export function verificationTables(config: PlaceholderConfig = defaultPlaceholderConfig()) {
  const exits = SEVEN_CLOUD_IDS.map(id => {
    const business = resolveBusinessExit(id, config, {vultrUp: true, fiveStoreUp: true});
    const management = resolveManagementChannel(id, config);
    return {
      hostId: id,
      region: regionOf(id),
      businessExit: business.exit,
      businessRef: business.ref,
      managementRef: management.ref,
      fallback: "fail-closed",
    };
  });
  const desktops = FIVE_DESKTOP_IDS.map((desktopId, index) => ({
    desktopId,
    hostId: DOMESTIC_CLOUD_IDS[index],
    gates: ["resources", "desktop", "authorization", "sameStoreRead", "handoff"],
  }));
  const restart = [
    {step: 1, check: "进程拉起后先读代次与唯一持有者，过期端禁止写"},
    {step: 2, check: "重放队列按任务键去重，送达不等于完成"},
    {step: 3, check: "排队超过 37 分钟且仍在线时继续重放，不按时钟断开"},
    {step: 4, check: "在线超过四小时仍保持会话，不按时钟强制断开"},
    {step: 5, check: "业务出口失败则停，不回落直连"},
  ];
  const sync = [
    {end: "Mac", check: "同单同版，generation 与 receiptId 对齐"},
    {end: "Windows", check: "同单同版，撤销优先于重放"},
    {end: "手机", check: "同单同版，不携带凭据"},
    {end: "七云", check: "只接受有效代次，状态回读脱敏"},
  ];
  return {exits, desktops, restart, sync};
}
