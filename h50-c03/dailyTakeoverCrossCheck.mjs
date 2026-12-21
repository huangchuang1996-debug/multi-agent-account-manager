// 日报（feishu）与接管证据（takeovers）只读跨模块联验。
// 端口契约：feishu() / takeovers() 均为异步函数，返回记录数组；本模块只读不写，单次调用不重试。

export const KEY_FIELDS = Object.freeze(['businessDay', 'storeId', 'platform', 'taskId']);

export const SIMULATION_FLAGS = Object.freeze([
  'simulated', 'simulatedOnly', 'simulation', 'mock', 'isMock', 'dryRun', 'synthetic', 'fake', 'fixture',
]);

const SIMULATED_SOURCES = new Set([
  'mock', 'simulated', 'simulation', 'fake', 'fixture', 'sandbox', 'dry-run', 'dryrun', 'synthetic',
]);

export const SIMULATED_SOURCE_MARKERS = Object.freeze(['mock-', 'test-fixture', '模拟', '虚构']);

export const SOURCE_FIELDS = Object.freeze(['source', 'origin', 'sourceSystem', 'dataSource', 'provenance']);

export const DEFAULT_REQUIRED_EVIDENCE = Object.freeze({
  report: Object.freeze(['sourceRecord', 'readback']),
  takeover: Object.freeze(['screenshot', 'operationLog']),
});

const DEFAULTS = Object.freeze({
  timeoutMs: 5000,
  utcOffsetMinutes: 480,
});

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

class ReadbackTimeout extends Error {
  constructor() {
    super('readback timeout');
    this.code = 'READBACK_TIMEOUT';
  }
}

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function isValidDay(s) {
  if (typeof s !== 'string') return false;
  const m = DAY_RE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function isCleanString(v) {
  return typeof v === 'string' && v.length > 0 && v === v.trim();
}

function localDayOf(iso, offsetMinutes) {
  if (typeof iso !== 'string') return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t + offsetMinutes * 60000).toISOString().slice(0, 10);
}

function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

function keyOf(r) {
  return KEY_FIELDS.map((f) => r[f]).join('|');
}

async function readPort(source, port, timeoutMs) {
  if (typeof port !== 'function') return { error: { source, code: 'port_missing' } };
  const controller = new AbortController();
  let timer;
  const call = Promise.resolve().then(() => port(Object.freeze({ signal: controller.signal })));
  call.catch(() => {});
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ReadbackTimeout());
    }, timeoutMs);
  });
  try {
    const value = await Promise.race([call, timeout]);
    if (!Array.isArray(value)) return { error: { source, code: 'readback_invalid_shape' } };
    return { rows: value };
  } catch (err) {
    // 只暴露错误类型，不回显原始报错文本，避免泄露端口内部信息。
    if (err instanceof ReadbackTimeout) return { error: { source, code: 'readback_timeout' } };
    return { error: { source, code: 'readback_failed', errorName: err?.name ?? typeof err } };
  } finally {
    clearTimeout(timer);
  }
}

function isSimulatedSourceText(v) {
  if (typeof v !== 'string') return false;
  const s = v.toLowerCase();
  return SIMULATED_SOURCES.has(s.trim()) || SIMULATED_SOURCE_MARKERS.some((m) => s.includes(m));
}

function hasSimulationMark(obj) {
  if (!isPlainObject(obj)) return false;
  if (SIMULATION_FLAGS.some((f) => Boolean(obj[f]))) return true;
  return SOURCE_FIELDS.some((f) => isSimulatedSourceText(obj[f]));
}

function resolveRequiredEvidence(option) {
  if (option === undefined) return { value: DEFAULT_REQUIRED_EVIDENCE };
  if (!isPlainObject(option)) return { error: true };
  const value = {};
  for (const side of ['report', 'takeover']) {
    const extra = option[side];
    if (extra === undefined) {
      value[side] = DEFAULT_REQUIRED_EVIDENCE[side];
      continue;
    }
    // 只能在默认证据之上追加，空数组或非法项一律拒绝，防止配置成“无证即过”。
    if (!Array.isArray(extra) || extra.length === 0 || !extra.every(isCleanString)) return { error: true };
    value[side] = Object.freeze([...new Set([...DEFAULT_REQUIRED_EVIDENCE[side], ...extra])]);
  }
  const unknown = Object.keys(option).filter((k) => k !== 'report' && k !== 'takeover');
  if (unknown.length > 0) return { error: true };
  return { value: Object.freeze(value) };
}

function evidenceStatus(evidence, requiredKinds) {
  if (!Array.isArray(evidence)) return { complete: false, simulated: false, refs: [] };
  const present = new Set();
  const refs = [];
  let simulated = false;
  for (const item of evidence) {
    if (!isPlainObject(item)) continue;
    if (hasSimulationMark(item) || isSimulatedSourceText(item.ref)) simulated = true;
    if (isCleanString(item.kind) && isCleanString(item.ref)) {
      present.add(item.kind);
      refs.push(`${item.kind}\u0000${item.ref}`);
    }
  }
  const complete = requiredKinds.length > 0 && requiredKinds.every((k) => present.has(k));
  return { complete, simulated, refs };
}

function collect(source, rows, errors) {
  const byKey = new Map();
  rows.forEach((row, index) => {
    const valid = isPlainObject(row)
      && KEY_FIELDS.every((f) => isCleanString(row[f]) && !row[f].includes('|'))
      && isValidDay(row.businessDay);
    if (!valid) {
      errors.push({ source, code: 'malformed_record', index });
      return;
    }
    const k = keyOf(row);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(row);
  });
  return byKey;
}

function checkSide(kind, records, ctx, issues, evidenceIndex, key) {
  const label = kind === 'report' ? 'report' : 'takeover';
  if (records.length === 0) issues.add(`missing_${label}`);
  if (records.length > 1) issues.add(`duplicate_${label}`);
  for (const r of records) {
    if (kind === 'report' && r.status !== 'ok') issues.add('report_status_not_ok');
    if (kind === 'takeover' && r.verdict !== 'pass') issues.add('takeover_verdict_not_pass');
    if (hasSimulationMark(r)) issues.add(`${label}_simulated`);
    const ev = evidenceStatus(r.evidence, ctx.requiredEvidence[kind]);
    if (!ev.complete) issues.add(`${label}_evidence_missing`);
    if (ev.simulated) issues.add(`${label}_simulated`);
    for (const ref of ev.refs) {
      const idx = `${kind}\u0000${ref}`;
      if (!evidenceIndex.has(idx)) evidenceIndex.set(idx, new Set());
      evidenceIndex.get(idx).add(key);
    }
    if (r.occurredAt !== undefined) {
      const day = localDayOf(r.occurredAt, ctx.utcOffsetMinutes);
      if (day === null) issues.add(`${label}_occurred_at_invalid`);
      else if (day !== r.businessDay) issues.add(`${label}_cross_day`);
    }
  }
}

/**
 * @param {{ feishu: Function, takeovers: Function }} ports
 * @param {{ businessDay?: string, timeoutMs?: number, utcOffsetMinutes?: number,
 *           requiredEvidence?: { report?: string[], takeover?: string[] } }} [options]
 */
export async function crossVerifyDailyTakeovers(ports, options = {}) {
  const errors = [];
  const required = resolveRequiredEvidence(options.requiredEvidence);
  if (required.error) errors.push({ source: 'options', code: 'invalid_required_evidence' });
  if (options.businessDay !== undefined && !isValidDay(options.businessDay)) {
    errors.push({ source: 'options', code: 'invalid_business_day' });
  }
  if (errors.length > 0) return finish(errors, []);
  const ctx = {
    timeoutMs: options.timeoutMs ?? DEFAULTS.timeoutMs,
    utcOffsetMinutes: options.utcOffsetMinutes ?? DEFAULTS.utcOffsetMinutes,
    requiredEvidence: required.value,
  };

  const [rep, tk] = await Promise.all([
    readPort('feishu', ports?.feishu, ctx.timeoutMs),
    readPort('takeovers', ports?.takeovers, ctx.timeoutMs),
  ]);
  if (rep.error) errors.push(rep.error);
  if (tk.error) errors.push(tk.error);
  if (rep.error || tk.error) return finish(errors, []);

  const reports = collect('feishu', rep.rows, errors);
  const takeovers = collect('takeovers', tk.rows, errors);
  const keys = [...new Set([...reports.keys(), ...takeovers.keys()])].sort();
  if (keys.length === 0) errors.push({ source: 'crossCheck', code: 'no_records' });

  const issuesByKey = new Map();
  const evidenceIndex = new Map();
  const ownersByTask = new Map();
  for (const key of keys) {
    const issues = new Set();
    issuesByKey.set(key, issues);
    const rs = reports.get(key) ?? [];
    const ts = takeovers.get(key) ?? [];
    checkSide('report', rs, ctx, issues, evidenceIndex, key);
    checkSide('takeover', ts, ctx, issues, evidenceIndex, key);
    const [businessDay, storeId, platform, taskId] = key.split('|');
    if (options.businessDay !== undefined && businessDay !== options.businessDay) {
      issues.add('out_of_scope_day');
    }
    if (!ownersByTask.has(taskId)) ownersByTask.set(taskId, []);
    ownersByTask.get(taskId).push({ key, businessDay, owner: `${storeId}|${platform}`, rs, ts });
  }

  for (const entries of ownersByTask.values()) {
    if (entries.length < 2) continue;
    const owners = new Set(entries.map((e) => e.owner));
    if (owners.size > 1) {
      for (const e of entries) issuesByKey.get(e.key).add('task_key_conflict');
    }
    for (const e of entries) {
      const lacksReport = e.rs.length === 0;
      const lacksTakeover = e.ts.length === 0;
      if (!lacksReport && !lacksTakeover) continue;
      const counterpartOnOtherDay = entries.some((o) => o.owner === e.owner
        && o.businessDay !== e.businessDay
        && ((lacksReport && o.rs.length > 0) || (lacksTakeover && o.ts.length > 0)));
      if (counterpartOnOtherDay) issuesByKey.get(e.key).add('cross_day_mismatch');
    }
  }

  for (const owners of evidenceIndex.values()) {
    if (owners.size < 2) continue;
    for (const key of owners) issuesByKey.get(key).add('evidence_reused');
  }

  const results = keys.map((key) => {
    const [businessDay, storeId, platform, taskId] = key.split('|');
    const issues = [...issuesByKey.get(key)].sort();
    return { key, businessDay, storeId, platform, taskId, pass: issues.length === 0, issues };
  });
  return finish(errors, results);
}

function finish(errors, results) {
  const passed = results.filter((r) => r.pass).length;
  return deepFreeze({
    ok: errors.length === 0 && results.length > 0 && passed === results.length,
    summary: { keys: results.length, passed, failed: results.length - passed },
    results,
    errors,
  });
}
