// prism-executor-authority.mjs — reusable offline executor-authority precheck.
//
// Scope: pure local evidence evaluation for the Prism executor fleet
// 七云 01/02/03/04/05/10/11 plus the five-store machine. No network, device,
// credential, process or deployment mutation lives here. The module answers
// two deployment-time questions:
//   1. Does every authority key have exactly one writable latest-generation holder?
//   2. Would one concrete write claim be fenced by holder + generation + lease?
//
// Input rows accept the camelCase shape emitted by ops_report status_json and
// the snake_case shape used by internal tests. Historical event replay is the
// audit module's job; this precheck consumes current per-endpoint snapshots or
// authoritative current rows and is intentionally conservative about conflicts.

export const CLOUD_EXECUTORS = Object.freeze(["01", "02", "03", "04", "05", "10", "11"]);
export const STORE_MACHINE_EXECUTOR = "windows";
export const EXECUTOR_FLEET = Object.freeze([...CLOUD_EXECUTORS, STORE_MACHINE_EXECUTOR]);
export const DEFAULT_PRIMARY_EXECUTOR = "02";
export const TAKEOVER_LEASE_MS = 15 * 60_000;

const EXECUTOR_SET = new Set(EXECUTOR_FLEET);
const ACTIVE_CLAIM_STATUSES = new Set(["active", "handover"]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" ? value.trim() : "";
const finite = (value) => {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};
const positiveInt = (value) => {
  const n = finite(value);
  return n !== undefined && Number.isSafeInteger(n) && n > 0 ? n : undefined;
};
const bool = (value) => value === true || value === "true";

export function normalizeExecutorId(value) {
  const raw = text(value);
  if (!raw) return null;
  if (raw === "五店机") return STORE_MACHINE_EXECUTOR;
  const compact = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!compact) return null;
  const stripped = compact.replace(/^(cloudmachine|cloud|yun|vm)/, "");
  const aliases = {
    "1": "01", "01": "01",
    "2": "02", "02": "02",
    "3": "03", "03": "03",
    "4": "04", "04": "04",
    "5": "05", "05": "05",
    "10": "10",
    "11": "11",
    windows: STORE_MACHINE_EXECUTOR,
    storemachine: STORE_MACHINE_EXECUTOR,
    wudian: STORE_MACHINE_EXECUTOR,
    wudianji: STORE_MACHINE_EXECUTOR,
  };
  const normalized = aliases[stripped] ?? null;
  return normalized && EXECUTOR_SET.has(normalized) ? normalized : null;
}

export const isCloudExecutor = (value) => CLOUD_EXECUTORS.includes(normalizeExecutorId(value));
export const isFleetExecutor = (value) => normalizeExecutorId(value) !== null;
export const takeoverKey = (storeId, platform, capability) => `${text(storeId)}|${text(platform)}|${text(capability)}`;

function field(row, ...names) {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== null) return row[name];
  }
  return undefined;
}

function sourceRows(input) {
  if (Array.isArray(input)) return input.map((row) => ({row}));
  if (!isObject(input)) return [];
  const direct = Array.isArray(input.takeovers) ? input.takeovers
    : Array.isArray(input.records) ? input.records
    : null;
  if (direct) return direct.map((row) => ({row, source: "input"}));
  const snapshots = Array.isArray(input.snapshots) ? input.snapshots : [];
  return snapshots.flatMap((snapshot, index) => {
    if (!isObject(snapshot)) return [];
    const rows = Array.isArray(snapshot.takeovers) ? snapshot.takeovers
      : Array.isArray(snapshot.records) ? snapshot.records
      : [];
    const label = text(snapshot.source) || text(snapshot.endpoint) || text(snapshot.executor) || `snapshot-${index + 1}`;
    return rows.map((row) => ({
      row,
      source: label,
      sourceExecutor: normalizeExecutorId(snapshot.executor ?? snapshot.endpoint),
      snapshotAtMs: finite(snapshot.atMs ?? snapshot.generatedAt ?? snapshot.capturedAtMs),
    }));
  });
}

export function normalizeTakeoverRow(row, context = {}) {
  if (!isObject(row)) return null;
  const storeId = text(field(row, "storeId", "store_id"));
  const platform = text(field(row, "platform"));
  const capability = text(field(row, "capability"));
  const key = text(field(row, "key")) || takeoverKey(storeId, platform, capability);
  const rawExecutor = text(field(row, "executor"));
  const executor = normalizeExecutorId(rawExecutor);
  const generation = positiveInt(field(row, "generation"));
  const rawPrimary = text(field(row, "primaryExecutor", "primary_executor", "returnExecutor", "return_executor"));
  // Never invent a return holder for a post-failover cloud row that omitted the
  // role binding. generation=1 records may infer their initial holder; legacy
  // 02/windows rows may infer the legacy pair. Anything else stays unknown and
  // fails validation instead of silently weakening handback checks.
  const primaryExecutor = normalizeExecutorId(rawPrimary)
    ?? (generation === 1 ? executor
      : executor === DEFAULT_PRIMARY_EXECUTOR || executor === STORE_MACHINE_EXECUTOR ? DEFAULT_PRIMARY_EXECUTOR
      : null);
  const leaseUntilMs = finite(field(row, "leaseUntilMs", "lease_until_ms"));
  const updatedAtMs = finite(field(row, "updatedAtMs", "updated_at_ms")) ?? context.snapshotAtMs;
  const status = text(field(row, "status")).toLowerCase();
  return {
    key,
    storeId,
    platform,
    capability,
    loginGroup: text(field(row, "loginGroup", "login_group")) || storeId,
    executor,
    rawExecutor,
    primaryExecutor,
    generation,
    leaseUntilMs,
    status,
    inFlightTask: text(field(row, "inFlightTask", "in_flight_task")),
    submissionUnknown: bool(field(row, "submissionUnknown", "submission_unknown")),
    handoverStartedMs: finite(field(row, "handoverStartedMs", "handover_started_ms")) ?? 0,
    standbyStopRequestedMs: finite(field(row, "standbyStopRequestedMs", "standby_stop_requested_ms")) ?? 0,
    standbyStoppedConfirmedMs: finite(field(row, "standbyStoppedConfirmedMs", "standby_stopped_confirmed_ms", "standbyStopConfirmedMs")) ?? 0,
    updatedAtMs,
    source: context.source ?? "input",
    sourceExecutor: context.sourceExecutor,
    snapshotAtMs: context.snapshotAtMs,
    raw: row,
  };
}

export function normalizeAuthorityRows(input) {
  const rows = [];
  const invalid = [];
  for (const item of sourceRows(input)) {
    const normalized = normalizeTakeoverRow(item.row, item);
    if (!normalized) {
      invalid.push({code: "row-invalid", message: "执行权行不是对象", source: item.source ?? "input"});
      continue;
    }
    rows.push(normalized);
  }
  return {rows, invalid};
}

function problem(code, message, extra = {}) {
  return {code, message, ...extra};
}

function groupBy(rows, keyFn) {
  const out = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    const list = out.get(key) ?? [];
    list.push(row);
    out.set(key, list);
  }
  return out;
}

function latest(rows) {
  return [...rows].sort((a, b) =>
    (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0)
    || String(a.source).localeCompare(String(b.source))
    || String(a.executor).localeCompare(String(b.executor)))[0];
}

function rowLeaseState(row, now) {
  if (row.leaseUntilMs === undefined) return "missing";
  return row.leaseUntilMs > now ? "live" : "expired";
}

function isStandbyHolder(row) {
  return !!row.executor && !!row.primaryExecutor && row.executor !== row.primaryExecutor;
}

function rowLabel(row) {
  return `${row.executor ?? row.rawExecutor ?? "未知"}/g${row.generation ?? "?"}/${row.status || "?"}`;
}

function validateRowShape(row) {
  const problems = [];
  if (!row.storeId || !row.platform || !row.capability || row.key !== takeoverKey(row.storeId, row.platform, row.capability)) {
    problems.push(problem("key-invalid", `执行权键要素不完整或不一致：${row.key || "空"}`, {key: row.key}));
  }
  if (!row.executor) {
    problems.push(problem("executor-unknown", `执行端 ${row.rawExecutor || "空"} 不在七云01/02/03/04/05/10/11或五店机识别范围`, {key: row.key}));
  }
  if (!row.primaryExecutor) {
    problems.push(problem("primary-executor-unknown", `回切目标执行端无法识别：${row.key}`, {key: row.key}));
  }
  if (!row.generation) {
    problems.push(problem("generation-invalid", `代次必须是正整数：${row.key}`, {key: row.key}));
  }
  if (!["active", "suspended", "handover"].includes(row.status)) {
    problems.push(problem("status-unknown", `执行权状态 ${row.status || "空"} 无法判定：${row.key}`, {key: row.key}));
  }
  if (row.leaseUntilMs === undefined) {
    problems.push(problem("lease-missing", `执行权租约到期时间缺失：${row.key}`, {key: row.key}));
  }
  if (row.standbyStoppedConfirmedMs && row.standbyStopRequestedMs && row.standbyStoppedConfirmedMs < row.standbyStopRequestedMs) {
    problems.push(problem("standby-stop-order", `备用停止确认早于停止请求：${row.key}`, {key: row.key}));
  }
  return problems;
}

function currentRowForWrite(rows, key) {
  const matching = rows.filter((row) => row.key === key);
  if (!matching.length) return {row: null, conflict: false, matching};
  const maxGeneration = Math.max(...matching.map((row) => row.generation ?? 0));
  const current = matching.filter((row) => row.generation === maxGeneration);
  const activeExecutors = new Set(current
    .filter((row) => ACTIVE_CLAIM_STATUSES.has(row.status))
    .map((row) => row.executor));
  return {row: latest(current), conflict: activeExecutors.size > 1, matching, maxGeneration};
}

export function evaluateExecutorWrite(input, claim, options = {}) {
  const now = finite(options.now) ?? Date.now();
  const {rows, invalid} = normalizeAuthorityRows(input);
  const body = isObject(claim) ? claim : {};
  const storeId = text(field(body, "storeId", "store_id"));
  const platform = text(body.platform);
  const capability = text(body.capability);
  const key = takeoverKey(storeId, platform, capability);
  const executor = normalizeExecutorId(body.executor);
  const generation = positiveInt(body.generation);
  const loginGroup = text(field(body, "loginGroup", "login_group")) || storeId;
  const atMs = finite(body.atMs ?? body.at) ?? now;
  const deny = (reason, detail, extra = {}) => ({
    status: "denied", granted: false, reason, detail, key, executor, generation, atMs, ...extra,
  });
  if (invalid.length) return deny("snapshot-invalid", invalid[0].message);
  if (!storeId || !platform || !capability) return deny("key-invalid", "写入声明缺门店、渠道或能力");
  if (!executor) return deny("executor-unknown", `写入执行端 ${text(body.executor) || "空"} 不在七云或五店机识别范围`);
  if (!generation) return deny("generation-invalid", "写入声明代次不是正整数");
  const {row, conflict} = currentRowForWrite(rows, key);
  if (!row) return deny("record_missing", `没有 ${key} 的执行权记录`);
  if (conflict) return deny("dual_authority_conflict", `${key} 同一代次有多个有效执行端声明`, {record: row});
  if (row.loginGroup !== loginGroup) return deny("login_group_mismatch", `登录主体不符：声明 ${loginGroup || "空"}，登记 ${row.loginGroup}`, {record: row});
  if (generation !== row.generation) return deny("generation_stale", `写入代次 g${generation} 不是当前最新代次 g${row.generation}`, {record: row});
  if (executor !== row.executor) return deny("executor_mismatch", `当前唯一持有者是 ${row.executor}，不是 ${executor}`, {record: row});
  if (row.status === "handover") return deny("handover_in_progress", "交还在途，新旧两端都禁止写入", {record: row});
  if (row.status === "suspended") return deny("authority_suspended", "执行权已挂起，等待恢复或接管", {record: row});
  if (row.status !== "active") return deny("authority_inactive", `执行权状态 ${row.status || "空"} 不可写`, {record: row});
  if (rowLeaseState(row, atMs) !== "live") return deny("lease_expired", `租约已于 ${row.leaseUntilMs} 到期，过期端禁止继续写`, {record: row});
  if (row.inFlightTask || row.submissionUnknown) return deny("in_flight_unresolved", "在途或未知提交未核销，禁止继续写", {record: row});
  if (isStandbyHolder(row)) {
    const conflictRow = rows.find((other) => other.key !== row.key
      && other.loginGroup === row.loginGroup
      && ACTIVE_CLAIM_STATUSES.has(other.status)
      && isStandbyHolder(other));
    if (conflictRow) {
      return deny("shared_login_standby_conflict", `共享登录主体已有备用端持有 ${conflictRow.key}`, {record: row, conflict: conflictRow});
    }
  }
  if (row.executor === STORE_MACHINE_EXECUTOR) {
    const conflictRow = rows.find((other) => other.key !== row.key
      && other.executor === STORE_MACHINE_EXECUTOR
      && ACTIVE_CLAIM_STATUSES.has(other.status));
    if (conflictRow) {
      return deny("store_machine_conflict", `五店机已在 ${conflictRow.key} 持有执行权`, {record: row, conflict: conflictRow});
    }
  }
  return {status: "granted", granted: true, reason: "", key, executor, generation, atMs, record: row};
}

function assessEndpoints(input, options, errors, warnings, checks) {
  const endpoints = Array.isArray(input?.executors) ? input.executors
    : Array.isArray(input?.endpoints) ? input.endpoints
    : [];
  if (!endpoints.length) {
    checks.push({id: "fleet.inventory", ok: !options.requireFleet, detail: options.requireFleet ? "missing endpoint inventory" : "endpoint inventory not provided"});
    if (options.requireFleet) errors.push(problem("fleet-inventory-missing", "部署预检要求提供执行端清单"));
    return;
  }
  const seen = new Map();
  const versions = new Map();
  for (const endpoint of endpoints) {
    if (!isObject(endpoint)) {
      errors.push(problem("endpoint-invalid", "执行端清单含非对象项"));
      continue;
    }
    const id = normalizeExecutorId(endpoint.id ?? endpoint.executor ?? endpoint.alias);
    if (!id) {
      errors.push(problem("endpoint-unknown", `执行端 ${text(endpoint.id ?? endpoint.executor ?? endpoint.alias) || "空"} 不在七云或五店机识别范围`));
      continue;
    }
    if (seen.has(id)) errors.push(problem("endpoint-duplicate", `执行端 ${id} 在清单中重复（${seen.get(id)} 与当前项）`));
    else seen.set(id, text(endpoint.id ?? endpoint.executor ?? endpoint.alias) || id);
    const version = text(endpoint.version ?? endpoint.appVersion ?? endpoint.buildVersion);
    if (version) {
      const key = version;
      versions.set(key, [...(versions.get(key) ?? []), id]);
    } else {
      warnings.push(problem("endpoint-version-missing", `执行端 ${id} 未声明版本，版本一致性未核`));
    }
  }
  if (options.requireFleet) {
    for (const id of EXECUTOR_FLEET) {
      if (!seen.has(id)) errors.push(problem("endpoint-missing", `执行端清单缺 ${id}`));
    }
  }
  if (versions.size > 1) {
    errors.push(problem("executor-version-mismatch", `执行端版本不一致：${[...versions.entries()].map(([v, ids]) => `${v}=${ids.join("/")}`).join("，")}`));
  }
  checks.push({
    id: "fleet.inventory",
    ok: !errors.some((e) => e.code.startsWith("endpoint") || e.code === "executor-version-mismatch" || e.code === "fleet-inventory-missing"),
    detail: `${seen.size}/${EXECUTOR_FLEET.length} executor identities normalized`,
  });
}

export function assessExecutorAuthority(input, options = {}) {
  const now = finite(options.now) ?? Date.now();
  const errors = [];
  const warnings = [];
  const checks = [];
  const {rows, invalid} = normalizeAuthorityRows(input);
  errors.push(...invalid.map((item) => problem(item.code, item.message, {source: item.source})));
  if (!rows.length) {
    errors.push(problem("authority-rows-missing", "没有可核的执行权快照或记录，部署前检查不得放行"));
  }
  for (const row of rows) errors.push(...validateRowShape(row));
  const validRows = rows.filter((row) => row.executor && row.generation && row.key === takeoverKey(row.storeId, row.platform, row.capability));
  const byKey = groupBy(validRows, (row) => row.key);
  const keyReports = {};

  for (const [key, keyRows] of byKey) {
    const keyErrors = [];
    const maxGeneration = Math.max(...keyRows.map((row) => row.generation ?? 0));
    const claims = keyRows.filter((row) => ACTIVE_CLAIM_STATUSES.has(row.status));
    const staleClaims = claims.filter((row) => row.generation < maxGeneration);
    for (const row of staleClaims) {
      keyErrors.push(problem("stale-generation-active", `${key} 旧代次 ${rowLabel(row)} 仍声称 active/handover；该端即使复活也只能读，禁止写`, {key}));
    }
    const latestClaims = claims.filter((row) => row.generation === maxGeneration);
    const latestExecutors = new Set(latestClaims.map((row) => row.executor));
    if (latestExecutors.size > 1) {
      keyErrors.push(problem("dual-authority-conflict", `${key} 最新代次 g${maxGeneration} 有多个执行端声明：${[...latestExecutors].join("/")}`, {key}));
    }
    const current = latest(latestClaims.length ? latestClaims : keyRows.filter((row) => row.generation === maxGeneration));
    const leaseState = current ? rowLeaseState(current, now) : "missing";
    let writable = false;
    let reason = "no-current-holder";
    if (!current || latestExecutors.size !== 1) {
      keyErrors.push(problem("no-single-holder", `${key} 没有唯一最新代次持有者`, {key}));
    } else if (current.status === "handover") {
      reason = "handover_in_progress";
      keyErrors.push(problem("handover-in-progress", `${key} 交还在途，部署前不得放行任何写入`, {key}));
    } else if (current.status !== "active") {
      reason = "authority_suspended";
      keyErrors.push(problem("authority-not-active", `${key} 最新持有者 ${rowLabel(current)} 不处于 active`, {key}));
    } else if (leaseState !== "live") {
      reason = "lease_expired";
      keyErrors.push(problem("lease-expired-active", `${key} ${rowLabel(current)} 租约已过期却仍声称 active，过期端禁止写`, {key}));
    } else if (current.inFlightTask || current.submissionUnknown) {
      reason = "in_flight_unresolved";
      keyErrors.push(problem("in-flight-unresolved", `${key} 在途或未知提交未核销，部署前禁止继续写`, {key}));
    } else {
      writable = true;
      reason = "granted";
    }
    keyReports[key] = {
      key,
      storeId: current?.storeId ?? keyRows[0]?.storeId ?? "",
      platform: current?.platform ?? keyRows[0]?.platform ?? "",
      capability: current?.capability ?? keyRows[0]?.capability ?? "",
      loginGroup: current?.loginGroup ?? keyRows[0]?.loginGroup ?? "",
      generation: maxGeneration,
      currentExecutor: latestExecutors.size === 1 ? [...latestExecutors][0] : null,
      status: current?.status ?? "missing",
      leaseUntilMs: current?.leaseUntilMs,
      writable,
      reason,
      sources: [...new Set(keyRows.map((row) => row.source))],
    };
    errors.push(...keyErrors);
    checks.push({id: `authority.singleHolder.${key}`, ok: writable, detail: writable
      ? `${key}: sole writable holder ${current.executor} g${maxGeneration}`
      : `${key}: ${reason}`});
  }

  const activeRows = validRows.filter((row) => ACTIVE_CLAIM_STATUSES.has(row.status));
  const windowsRows = activeRows.filter((row) => row.executor === STORE_MACHINE_EXECUTOR);
  const windowsKeys = new Set(windowsRows.map((row) => row.key));
  checks.push({id: "authority.storeMachineExclusive", ok: windowsKeys.size <= 1, detail: windowsKeys.size <= 1
    ? `store machine holds at most one key (${windowsKeys.size})`
    : `store machine claims ${windowsKeys.size} keys`});
  if (windowsKeys.size > 1) {
    errors.push(problem("store-machine-conflict", `五店机任一时刻只能服务一个键，当前重叠：${[...windowsKeys].join("、")}`));
  }

  const standbyRows = activeRows.filter(isStandbyHolder);
  const byLogin = groupBy(standbyRows, (row) => row.loginGroup);
  for (const [loginGroup, groupRows] of byLogin) {
    const keys = new Set(groupRows.map((row) => row.key));
    if (keys.size > 1) {
      errors.push(problem("shared-login-standby-conflict", `共享登录主体 ${loginGroup} 内备用端持权键重叠：${[...keys].join("、")}`));
    }
  }
  checks.push({id: "authority.sharedLoginStandbyMutex", ok: ![...byLogin.values()].some((groupRows) => new Set(groupRows.map((row) => row.key)).size > 1),
    detail: "standby-held keys are exclusive per login group"});

  assessEndpoints(isObject(input) ? input : {}, options, errors, warnings, checks);

  const hasKeyErrors = Object.values(keyReports).some((report) => !report.writable);
  const ok = errors.length === 0 && !hasKeyErrors;
  return {
    schema: "prism-executor-authority-v1",
    generatedAt: now,
    offlineOnly: true,
    ok,
    errors,
    warnings,
    checks,
    keys: keyReports,
    fleet: {
      clouds: [...CLOUD_EXECUTORS],
      storeMachine: STORE_MACHINE_EXECUTOR,
      executors: [...EXECUTOR_FLEET],
    },
    stats: {
      rows: rows.length,
      keys: Object.keys(keyReports).length,
      writableKeys: Object.values(keyReports).filter((report) => report.writable).length,
    },
  };
}

export function evaluateExecutorWriteClaims(input, claims, options = {}) {
  const list = Array.isArray(claims) ? claims : [claims];
  return list.map((claim, index) => ({
    index,
    label: text(claim?.id ?? claim?.taskId ?? claim?.operation) || `claim-${index + 1}`,
    ...evaluateExecutorWrite(input, claim, options),
  }));
}
