#!/usr/bin/env node
// prism-acceptance-187.mjs — offline parser, operation mapper, evidence gate,
// and failure-attribution validator for the 187-item post-packaging checklist.
//
// It never marks a row passed by itself. Compile output, branch delivery,
// offline tests, and simulations are explicitly non-pass evidence classes.

import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function expectedVersionForPlatform(platform, contract) {
  if (!contract) return null;
  const mobileVersion = contract.mobileVersion ?? contract.mobile ?? null;
  if (platform === 'ios' || platform === 'iosNative') return mobileVersion;
  if (platform === 'macos' || platform === 'windows') {
    return contract.split ? (contract.desktop ?? null) : (contract.desktop ?? mobileVersion ?? null);
  }
  return null;
}

function resolvePlatformVersionContract(doc) {
  const declared = doc?.versionContract && typeof doc.versionContract === 'object' ? doc.versionContract : null;
  const desktop = declared?.desktop ?? doc?.delivery?.overlayVersion ?? null;
  const mobileVersion = declared?.mobileVersion ?? declared?.mobile ?? doc?.delivery?.baseVersion ?? null;
  return {
    desktop: desktop || null,
    mobileVersion: mobileVersion || null,
    split: Boolean(desktop && mobileVersion && desktop !== mobileVersion),
    source: declared?.source ?? null,
  };
}

function readPlatformVersionContract(root) {
  const base = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
  const overlay = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.desktop.conf.json'), 'utf8'));
  return resolvePlatformVersionContract({
    versionContract: {
      desktop: overlay.version,
      mobileVersion: base.version,
      source: 'src-tauri/tauri.desktop.conf.json+base',
    },
  });
}

export function validateAcceptancePlatformVersions(doc, contract) {
  const errors = [];
  const packages = Array.isArray(doc?.platformPackages) ? doc.platformPackages : [];
  if (!contract?.split || packages.length === 0) return { ok: true, errors, checked: false };
  const desktop = packages.filter((pkg) => pkg?.platform === 'macos' || pkg?.platform === 'windows');
  const desktopVersions = [...new Set(desktop.map((pkg) => pkg?.version).filter(Boolean))];
  if (desktopVersions.length > 1) errors.push(`desktop versions disagree: ${desktopVersions.join(', ')}`);
  for (const pkg of packages) {
    const expected = expectedVersionForPlatform(pkg?.platform, contract);
    const declared = typeof pkg?.version === 'string' ? pkg.version : '';
    const observed = typeof pkg?.observedVersion === 'string' ? pkg.observedVersion : '';
    if (!declared) errors.push(`${pkg?.platform ?? 'unknown'}: missing platform package version`);
    else if (!expected || declared !== expected) errors.push(`${pkg.platform}: version ${declared} != contract ${expected ?? 'missing'}`);
    if (!observed) errors.push(`${pkg?.platform ?? 'unknown'}: missing observed/plist version; self-reported version is not enough`);
    else if (expected && observed !== expected) errors.push(`${pkg.platform}: observed version ${observed} != contract ${expected}`);
    if (declared && observed && declared !== observed) errors.push(`${pkg.platform}: self-reported version ${declared} != observed ${observed}`);
  }
  return { ok: errors.length === 0, errors, checked: true };
}

export const ACCEPTANCE_TOTAL = 187;
export const STATUSES = Object.freeze(['未测', '通过', '失败', '受阻', '待复验']);
export const NON_PASS_EVIDENCE_CLASSES = Object.freeze(['branch-delivery', 'offline-test', 'compile', 'simulation', 'static-audit']);
export const PASS_EVIDENCE_CLASS = 'real-device';
export const EVIDENCE_CLASSES = Object.freeze(['none', PASS_EVIDENCE_CLASS, ...NON_PASS_EVIDENCE_CLASSES]);
export const FAILURE_ATTRIBUTIONS = Object.freeze([
  'product-defect',
  'test-harness',
  'fixture-or-contract-drift',
  'environment',
  'authorization',
  'signing-or-provisioning',
  'evidence-missing',
  'deployment-topology',
]);
export const EVIDENCE_FIELD_MAP = Object.freeze({
  '编号': 'id',
  '机器': 'machine',
  '操作者': 'operator',
  '时间': 'time',
  '步骤': 'steps',
  '任务号': 'taskId',
  '预期': 'expected',
  '实测': 'actual',
  '证据引用': 'evidenceRefs',
  '判定': 'verdict',
  '失败原因': 'failureReason',
  '修复提交': 'fixCommit',
  '复测': 'retest',
  '独立复核人': 'independentReviewer',
});
export const REQUIRED_EVIDENCE_FIELDS = Object.freeze(Object.keys(EVIDENCE_FIELD_MAP));

const CATEGORY_EXPECTATIONS = Object.freeze([
  ['原任务回归', 28],
  ['三端安装包与安装', 21],
  ['八机部署', 56],
  ['云桌面窗口', 35],
  ['五店十分钟业务窗', 30],
  ['实机业务', 17],
]);

export const SEVEN_CLOUD_NODES = Object.freeze(['01', '02', '03', '04', '05', '10', '11']);
export const DUAL_MACHINE_SUPPLEMENT_IDS = Object.freeze([
  'DM-1', 'DM-2', 'DM-3', 'DM-4', 'DM-5', 'DM-6', 'DM-7', 'DM-8', 'DM-9', 'DM-10',
]);
export const CONTINUE_FIRST_READONLY_IDS = Object.freeze(['Mac-5', 'Win-5', 'iOS-5']);
export const CONTINUE_SYNC_IDS = Object.freeze(['T5']);
export const CONTINUE_ATTACHMENT_IDS = Object.freeze(['T15', 'A05']);
export const PAUSED_LOGIN_ACTIONS = Object.freeze([
  { id: 'PAUSE-DEVICE-LOGIN-SYNC', action: '设备登录同步', inDenominator: false },
  { id: 'PAUSE-01-THREE-MACHINE-LOGIN', action: '01三机登录与关 Mac 试点', inDenominator: false },
  { id: 'PAUSE-NINE-SEAT-AUTH', action: '九席授权', inDenominator: false },
  { id: 'PAUSE-DOUYIN-LOGIN', action: '抖音登录', inDenominator: false },
  { id: 'PAUSE-FEISHU-WAKE', action: '飞书唤醒', inDenominator: false },
]);

function isSevenCloudRetiredId(id) {
  return SEVEN_CLOUD_NODES.some((node) => id.startsWith(`N${node}-`) || id.startsWith(`W${node}-`));
}

function rowText(row) {
  return `${row.object ?? ''} ${row.scope ?? ''} ${row.requirement ?? ''} ${row.installOperation ?? ''}`;
}

function isPausedLoginActionRow(row) {
  const text = rowText(row);
  if (/设备登录同步|多设备登录同步|跨设备登录同步/.test(text)) return '设备登录同步';
  if (/01三机登录|三机登录|关 Mac 试点|关Mac试点/.test(text)) return '01三机登录与关 Mac 试点';
  if (/九席授权/.test(text)) return '九席授权';
  if (/抖音登录/.test(text)) return '抖音登录';
  if (/飞书唤醒/.test(text)) return '飞书唤醒';
  return null;
}

function isContinueTestingRow(row) {
  if (CONTINUE_FIRST_READONLY_IDS.includes(row.id)) return true;
  if (CONTINUE_SYNC_IDS.includes(row.id) || CONTINUE_ATTACHMENT_IDS.includes(row.id)) return true;
  if (/^W\d{2}-[1-5]$/.test(row.id)) return true;
  if (/^S\d-/.test(row.id)) return true;
  if (row.id === 'T2') return true;
  const text = rowText(row);
  if (/只读单|受限只读|附件|多端同步|普通业务/.test(text) && !isPausedLoginActionRow(row)) return true;
  return false;
}

function loginPrerequisiteReason(row) {
  const text = rowText(row);
  if (CONTINUE_FIRST_READONLY_IDS.includes(row.id)) {
    return '首次真实只读单仍要测；若安装版缺登录前提，单列实际阻塞，不得改记暂停';
  }
  if (/^W\d{2}-[1-5]$/.test(row.id)) {
    return '云桌面环境与受限只读仍要测；无业务授权只记环境通过，缺登录前提时单列实际阻塞';
  }
  if (/^S\d-/.test(row.id)) {
    return '五店十分钟业务窗仍要测；店内登录前提缺失时单列实际阻塞，不触发新登录';
  }
  if (['T7', 'T8', 'T12', 'T13', 'T14'].includes(row.id)) {
    return '实机业务页仍要测；缺登录前提时单列实际阻塞';
  }
  if (/无业务授权|不复制登录态/.test(text)) {
    return '提醒不复制登录态，不等于暂停；缺登录前提时单列实际阻塞';
  }
  return null;
}

export function listAcceptanceBoards(map, evidenceDoc = null) {
  const rows = map?.rows ?? [];
  const evidenceById = new Map((evidenceDoc?.rows ?? []).map((row) => [row.id, row]));
  const statusOf = (id) => evidenceById.get(id)?.status ?? rows.find((row) => row.id === id)?.status ?? '未测';
  const evidenceClassOf = (id) => evidenceById.get(id)?.evidenceClass ?? 'none';
  const sevenCloudRetired = rows.filter((row) => isSevenCloudRetiredId(row.id)).map((row) => ({
    id: row.id, status: statusOf(row.id), inDenominator: true, newTarget: false,
  }));
  const dualMachineReplacement = DUAL_MACHINE_SUPPLEMENT_IDS.map((id) => ({
    id, status: '未测', inDenominator: false, nodes: ['lenovo', '084'], excluded: ['105', ...SEVEN_CLOUD_NODES],
  }));
  const paused187 = rows.filter((row) => isPausedLoginActionRow(row)).map((row) => ({
    id: row.id, status: statusOf(row.id), action: isPausedLoginActionRow(row), inDenominator: true,
  }));
  const loginPausedActions = PAUSED_LOGIN_ACTIONS.map((item) => ({
    ...item, status: '暂停', reason: '本轮范围暂停：不触发该类登录或唤醒',
  }));
  const continueTesting = rows.filter((row) => isContinueTestingRow(row) && !isPausedLoginActionRow(row)).map((row) => ({
    id: row.id, status: statusOf(row.id), reason: '普通业务同步、只读单或附件仍要测',
  }));
  const loginPrerequisiteBlocked = rows.filter((row) => loginPrerequisiteReason(row)).map((row) => {
    const evidence = evidenceById.get(row.id);
    const blockedNow = evidence?.status === '受阻' && (
      evidence?.attribution === 'authorization' || /登录前提|缺登录|未登录/.test(`${evidence?.failureReason ?? ''} ${evidence?.actual ?? ''}`)
    );
    return {
      id: row.id,
      status: statusOf(row.id),
      blockedNow,
      reason: loginPrerequisiteReason(row),
    };
  });
  const untested = rows.filter((row) => statusOf(row.id) === '未测').map((row) => row.id);
  const realDevicePass = rows.filter((row) => statusOf(row.id) === '通过' && evidenceClassOf(row.id) === PASS_EVIDENCE_CLASS).map((row) => row.id);
  const offlineOrCompilePassAttempts = rows.filter((row) => {
    const evidence = evidenceById.get(row.id);
    return evidence && evidence.status === '通过' && evidence.evidenceClass !== PASS_EVIDENCE_CLASS;
  }).map((row) => row.id);
  return {
    denominator: ACCEPTANCE_TOTAL,
    sevenCloudRetired: {
      note: '旧七云 01/02/03/04/05/10/11 仍留在 187 历史分母，但不是本轮新部署目标。',
      count: sevenCloudRetired.length,
      ids: sevenCloudRetired,
    },
    dualMachineReplacement: {
      note: 'Lenovo+084 双机是补充门槛，不改变 187 分母；排除 105 训练机与旧七云。',
      count: dualMachineReplacement.length,
      ids: dualMachineReplacement,
    },
    loginPaused: {
      note: '暂停仅限设备登录同步、01三机登录与关 Mac 试点、九席授权、抖音登录、飞书唤醒。Mac-5/Win-5/iOS-5 首次真实只读操作、普通业务同步和附件仍要测。',
      count: loginPausedActions.length + paused187.length,
      actions: loginPausedActions,
      ids: paused187,
    },
    continueTesting: {
      note: '首次真实只读操作、中文与附件回执、普通业务同步仍列入待测，不因出现登录字样改暂停。',
      count: continueTesting.length,
      ids: continueTesting,
    },
    loginPrerequisiteBlocked: {
      note: '缺登录前提时单列实际阻塞；这些编号仍留在 187 分母，且不并入暂停登录。',
      count: loginPrerequisiteBlocked.length,
      blockedNowCount: loginPrerequisiteBlocked.filter((row) => row.blockedNow).length,
      ids: loginPrerequisiteBlocked,
    },
    untestedVsRealDevicePass: {
      untestedCount: untested.length,
      realDevicePassCount: realDevicePass.length,
      untested,
      realDevicePass,
      offlineOrCompilePassAttempts,
      note: '只有 evidenceClass=real-device 的通过计入实机通过；离线测试、编译、模拟不得计入。',
    },
  };
}

export function parseAcceptanceRows(markdown) {
  const rows = [];
  for (const line of String(markdown ?? '').split(/\r?\n/)) {
    if (!line.startsWith('|') || line.startsWith('|---') || line.includes('|编号|')) continue;
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
    if (cells.length < 5) continue;
    rows.push({ id: cells[0], object: cells[1], scope: cells[2], requirement: cells[3], initialStatus: cells[4] });
  }
  return rows;
}

function classifyId(id) {
  if (/^[A-E]\d{2}$/.test(id)) return '原任务回归';
  if (/^(Mac|Win|iOS)-[1-7]$/.test(id)) return '三端安装包与安装';
  if (/^N(?:五店机|\d{2})-[1-7]$/.test(id)) return '八机部署';
  if (/^W\d{2}-[1-5]$/.test(id)) return '云桌面窗口';
  if (/^S\d-[^-]+-[1-3]$/.test(id)) return '五店十分钟业务窗';
  if (/^T(?:[1-9]|1[0-7])$/.test(id)) return '实机业务';
  return null;
}

function packageOperation(id, scope) {
  const platform = id.split('-')[0];
  const common = {
    artifact: '同一候选提交的同平台安装包，记录文件名、版本、commit、tree、SHA-256、签名/公证或平台供应证据',
    compatibility: '显示名为折光；bundle id 保持 com.ldjx.accountmanager；旧叠号资料目录不得被静默改名或删除',
  };
  const operations = {
    '核安装包': '离线核对包元数据、哈希、签名状态、系统架构、版本与候选提交；未签名或未公证只记编译/打包证据',
    '隔离干净安装': '在获授权隔离机干净安装，从系统入口冷启并记录首屏、进程和安装日志',
    '旧版升级': '先安装旧叠号包，再升级折光包，验证旧 bundle id 数据、登录资料引用和回退锚点保留',
    '运行身份': '核对菜单、窗口/托盘名称、进程、bundle identifier 与安装注册项；不得把旧名当新包证据',
    '首次真实操作': '在安装后执行一项获授权真实只读操作，串联发起端、执行端、结果和回传端',
    '退出重启': '退出、冷启、系统重启后复查会话、任务状态、数据目录和异常日志',
    '回退演练': '按记录回退到上一可安装版本，验证版本、数据完整性和再次升级路径',
  };
  return {
    category: '三端安装包与安装',
    platform,
    installOperation: operations[scope] ?? `未识别的安装生命周期步骤：${scope}`,
    evidence: [common.artifact, common.compatibility, '真实机器、系统版本、操作者、起止时间、截图或日志引用、失败现场与独立复核人'],
  };
}

function deploymentOperation(scope) {
  const operations = {
    '部署前': '核对主机身份、授权窗口、制品版本/SHA-256、备份、回退版本、在途写与独立管理通道',
    '安装启动': '安装或更新目标制品，从服务管理器启动，回读版本、进程/PID、健康接口和同单回执',
    '境外出口': '从真实业务进程访问获授权境外检测端，与同时间 Vultr 对照证据匹配',
    '境内出口': '从同一真实业务进程访问境内检测端，按当时拓扑对照指定境内出口并记录脱敏匹配值',
    '故障隔离': '在可回退隔离条件下断开一路出口，验证该路停止并告警、无静默直连、管理通道保留',
    '重启恢复': '维护窗口内重启服务或主机，复查版本、进程、出口、同步和未决任务去重',
    '交班回退': '按实际 apply 顺序逆序回退，核旧版制品摘要、数据完整、旧端不抢写和管理通道保留',
  };
  return operations[scope] ?? `未识别的部署步骤：${scope}`;
}

export function mapAcceptanceRow(row) {
  const category = classifyId(row.id);
  if (!category) return null;
  const base = {
    id: row.id,
    category,
    object: row.object,
    scope: row.scope,
    requirement: row.requirement,
    status: row.initialStatus,
    evidenceRequired: true,
    passEvidenceClass: PASS_EVIDENCE_CLASS,
    nonPassEvidenceClasses: NON_PASS_EVIDENCE_CLASSES,
    requiredFields: REQUIRED_EVIDENCE_FIELDS,
  };
  if (category === '三端安装包与安装') {
    const mapped = packageOperation(row.id, row.scope);
    return {
      ...base,
      installOperation: `${mapped.installOperation}；原始验收要求：${row.requirement}`,
      platform: mapped.platform,
      evidenceExpectations: [`原始验收要求：${row.requirement}`, ...mapped.evidence],
    };
  }
  if (category === '八机部署') {
    return {
      ...base,
      installOperation: `${deploymentOperation(row.scope)}；原始验收要求：${row.requirement}`,
      evidenceExpectations: [`原始验收要求：${row.requirement}`, '逐机授权窗口、制品/备份/回退 SHA-256、真实业务进程证据、目的地出口对照、失败归因和独立复核'],
    };
  }
  if (category === '云桌面窗口') {
    return {
      ...base,
      installOperation: `在安装后的云桌面逐窗核对真实 Chrome、显示器、独立配置、目标身份、出口和受限只读操作；不以同步截图替代现场；原始验收要求：${row.requirement}`,
      evidenceExpectations: [`原始验收要求：${row.requirement}`, '窗口编号、机器、显示器/分辨率、浏览器进程、目标身份、境内外出口证据、授权边界和复核人'],
    };
  }
  if (category === '五店十分钟业务窗') {
    return {
      ...base,
      installOperation: `使用安装版在真实业务窗口连续观察十分钟，核对门店、平台字段、业务日、采集时间、回执和飞书行版本；原始验收要求：${row.requirement}`,
      evidenceExpectations: [`原始验收要求：${row.requirement}`, '门店ID、平台、执行席、业务日、原始字段、回执编号、飞书行版本、缺失原因和重复采集检查'],
    };
  }
  if (category === '实机业务') {
    return {
      ...base,
      installOperation: `在安装版上串联真实业务发起、执行、平台结果、回传和独立复核；危险故障只在可回退隔离环境注入；原始验收要求：${row.requirement}`,
      evidenceExpectations: [`原始验收要求：${row.requirement}`, '真实任务号、角色/设备分子、授权边界、平台原件、回执、失败现场、修复提交、复测和72小时适用窗口'],
    };
  }
  return {
    ...base,
    installOperation: `在同一候选安装包上针对「${row.scope}」重放该任务的正反例回归；原始验收要求：${row.requirement}；源码、分支交付、离线测试或编译证据不得计为通过`,
    evidenceExpectations: [`原始验收要求：${row.requirement}`, '候选包 SHA-256、安装后运行版本、正例、反例、失败断言、复核人和适用平台'],
  };
}

export function buildAcceptance187Map(markdown) {
  const rows = parseAcceptanceRows(markdown);
  const errors = [];
  if (rows.length !== ACCEPTANCE_TOTAL) errors.push(`rows: expected ${ACCEPTANCE_TOTAL}, got ${rows.length}`);
  const seen = new Set();
  const counts = new Map();
  const mappedRows = [];
  for (const [index, row] of rows.entries()) {
    if (seen.has(row.id)) errors.push(`${row.id}: duplicate acceptance id at row ${index + 1}`);
    seen.add(row.id);
    if (row.initialStatus !== '未测') errors.push(`${row.id}: invalid initial status ${row.initialStatus}; canonical checklist rows must start 未测`);
    const mapped = mapAcceptanceRow(row);
    if (!mapped) {
      errors.push(`${row.id}: no operation/evidence mapping`);
      continue;
    }
    counts.set(mapped.category, (counts.get(mapped.category) ?? 0) + 1);
    mappedRows.push({ ...mapped, order: index + 1 });
  }
  for (const [category, expected] of CATEGORY_EXPECTATIONS) {
    const actual = counts.get(category) ?? 0;
    if (actual !== expected) errors.push(`${category}: expected ${expected}, got ${actual}`);
  }
  const result = {
    schema: 'prism-acceptance-187-install-map-v1',
    totalItems: ACCEPTANCE_TOTAL,
    passCount: 0,
    evidenceFieldMap: EVIDENCE_FIELD_MAP,
    evidenceClasses: EVIDENCE_CLASSES,
    rows: mappedRows,
    categories: CATEGORY_EXPECTATIONS.map(([name, count]) => ({ name, count, status: '未测' })),
    errors,
    note: '离线映射只规定安装操作和证据口径；没有 real-device 证据不得记通过。',
  };
  result.boards = listAcceptanceBoards(result);
  return result;
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validateAcceptanceEvidenceDocument(doc, map) {
  const errors = [];
  const warnings = [];
  const known = new Map((map?.rows ?? []).map((row) => [row.id, row]));
  if (doc?.schema !== 'prism-acceptance-evidence-v1') errors.push('schema must be prism-acceptance-evidence-v1');
  if (!nonempty(doc?.version)) errors.push('version missing');
  if (!/^[0-9a-f]{40}$/i.test(doc?.commit ?? '')) errors.push('commit must be a full 40-hex SHA');
  if (!/^[0-9a-f]{64}$/i.test(doc?.artifact?.sha256 ?? '')) errors.push('artifact.sha256 must be 64 hex characters');
  if (!nonempty(doc?.artifact?.filename)) errors.push('artifact.filename missing');
  if (!Array.isArray(doc?.rows)) {
    errors.push('rows must be an array');
    return { ok: false, errors, warnings, passCount: 0, coverageCount: 0, missingCount: known.size, complete: false, accepted: false };
  }
  const seen = new Set();
  let passCount = 0;
  for (const [index, row] of doc.rows.entries()) {
    const label = row?.id ?? `row-${index + 1}`;
    if (!known.has(row?.id)) errors.push(`${label}: unknown acceptance id`);
    if (seen.has(row?.id)) errors.push(`${label}: duplicate evidence row`);
    seen.add(row?.id);
    if (!STATUSES.includes(row?.status)) errors.push(`${label}: invalid status ${row?.status}`);
    for (const field of ['machine', 'operator', 'time', 'steps', 'taskId', 'expected', 'actual', 'verdict', 'failureReason', 'fixCommit', 'retest', 'independentReviewer']) {
      if (!nonempty(row?.[field])) errors.push(`${label}: required evidence field ${field} missing or empty, use 无 when not applicable`);
    }
    if (nonempty(row?.time) && row.time.trim() !== '无' && Number.isNaN(Date.parse(row.time))) errors.push(`${label}: time must be parseable ISO-8601 text or 无 for 未测 rows`);
    if (row?.status !== '未测' && row?.time?.trim() === '无') errors.push(`${label}: time cannot be 无 once status is ${row.status}`);
    if (!Array.isArray(row?.evidenceRefs) || row.evidenceRefs.filter(nonempty).length === 0) errors.push(`${label}: evidenceRefs required`);
    const evidenceClass = row?.evidenceClass;
    if (!EVIDENCE_CLASSES.includes(evidenceClass)) {
      errors.push(`${label}: evidenceClass must be one of ${EVIDENCE_CLASSES.join('/')}`);
    }
    if (NON_PASS_EVIDENCE_CLASSES.includes(evidenceClass) && row?.status === '通过') {
      errors.push(`${label}: ${evidenceClass} cannot count as 通过`);
    }
    if (row?.status === '通过') {
      passCount += 1;
      if (evidenceClass !== PASS_EVIDENCE_CLASS) errors.push(`${label}: pass requires evidenceClass=${PASS_EVIDENCE_CLASS}`);
    }
    if (row?.status === '失败' || row?.status === '受阻') {
      if (row?.failureReason === '无') errors.push(`${label}: failureReason required for ${row.status}`);
      if (!FAILURE_ATTRIBUTIONS.includes(row?.attribution)) {
        errors.push(`${label}: attribution must be one of ${FAILURE_ATTRIBUTIONS.join('/')}`);
      }
    }
    if (row?.status === '待复验') {
      if (!/^[0-9a-f]{40}$/i.test(row?.fixCommit ?? '')) errors.push(`${label}: fixCommit for 待复验 must be a full 40-hex commit SHA`);
    }
  }
  const missingIds = [...known.keys()].filter((id) => !seen.has(id));
  for (const id of missingIds) errors.push(`${id}: missing evidence row; 187-row coverage is required`);
  if (doc?.summary?.passCount != null && doc.summary.passCount !== passCount) {
    errors.push(`summary.passCount ${doc.summary.passCount} != computed ${passCount}`);
  }
  const coverageCount = [...seen].filter((id) => known.has(id)).length;
  const complete = missingIds.length === 0 && known.size === ACCEPTANCE_TOTAL;
  const accepted = errors.length === 0 && complete && passCount === ACCEPTANCE_TOTAL;
  const boards = listAcceptanceBoards(map, doc);
  const contract = resolvePlatformVersionContract(doc);
  const platformVersionResult = validateAcceptancePlatformVersions(doc, contract);
  if (platformVersionResult.checked && !platformVersionResult.ok) errors.push(...platformVersionResult.errors);
  const acceptedAfterVersions = errors.length === 0 && complete && passCount === ACCEPTANCE_TOTAL;
  return { ok: errors.length === 0, errors, warnings, passCount, coverageCount, missingCount: missingIds.length, complete, accepted: acceptedAfterVersions, boards, platformVersionResult };
}

function parseArgs(argv) {
  const opts = { acceptance: 'night/ACCEPTANCE.md', evidence: null, json: false, map: false, boards: false, sourceRoot: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${arg} requires a value`);
      return argv[i];
    };
    if (arg === '--acceptance') opts.acceptance = resolve(next());
    else if (arg === '--validate-evidence') opts.evidence = resolve(next());
    else if (arg === '--source-root') opts.sourceRoot = resolve(next());
    else if (arg === '--map') opts.map = true;
    else if (arg === '--boards') opts.boards = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: node scripts/prism-acceptance-187.mjs [--acceptance FILE] [--map] [--boards] [--validate-evidence FILE] [--source-root DIR] [--json]');
      process.exit(0);
    } else throw new Error(`unknown arg: ${arg}`);
  }
  return opts;
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const markdown = readFileSync(opts.acceptance, 'utf8');
  const map = buildAcceptance187Map(markdown);
  let evidenceResult = null;
  if (opts.evidence) {
    const doc = JSON.parse(readFileSync(opts.evidence, 'utf8'));
    if (opts.sourceRoot) doc.versionContract = readPlatformVersionContract(opts.sourceRoot);
    evidenceResult = validateAcceptanceEvidenceDocument(doc, map);
  }
  const boards = evidenceResult?.boards ?? map.boards;
  const ok = map.errors.length === 0 && (!evidenceResult || evidenceResult.ok);
  if (opts.map) {
    console.log(JSON.stringify({ ...map, errors: undefined }, null, 2));
  } else if (opts.boards) {
    console.log(JSON.stringify({ totalItems: map.totalItems, passCount: evidenceResult?.passCount ?? 0, boards }, null, 2));
  } else if (opts.json) {
    console.log(JSON.stringify({ ok, accepted: evidenceResult?.accepted ?? false, mapErrors: map.errors, totalItems: map.totalItems, passCount: evidenceResult?.passCount ?? 0, boards, evidence: evidenceResult }, null, 2));
  } else {
    for (const error of map.errors) console.log(`FAIL ${error}`);
    if (map.errors.length === 0) console.log(`PASS acceptance rows=${map.rows.length} categories=${map.categories.length} passCount=0`);
    if (map.errors.length === 0 && boards) {
      console.log(`BOARD sevenCloudRetired=${boards.sevenCloudRetired.count} dualMachineReplacement=${boards.dualMachineReplacement.count} loginPaused=${boards.loginPaused.count} continueTesting=${boards.continueTesting.count} loginPrerequisiteBlocked=${boards.loginPrerequisiteBlocked.count} untested=${boards.untestedVsRealDevicePass.untestedCount} realDevicePass=${boards.untestedVsRealDevicePass.realDevicePassCount}`);
    }
    if (evidenceResult) {
      for (const error of evidenceResult.errors) console.log(`FAIL evidence ${error}`);
      console.log(`${evidenceResult.ok ? 'PASS' : 'FAIL'} evidence passCount=${evidenceResult.passCount}`);
    }
  }
  return ok ? 0 : 1;
}

const invokedAsCli = process.argv[1] && import.meta.url.startsWith('file:') && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
if (invokedAsCli) {
  try {
    process.exit(main());
  } catch (error) {
    console.error(`ACCEPTANCE_187_ERROR ${error.stack || error}`);
    process.exit(2);
  }
}
