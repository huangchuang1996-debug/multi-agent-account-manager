// 1523C 三路真实只读宿主输出 → bindH49PanelVerifyFeed 的消费层。
// 宿主端口可注入：生产接 F reconcileDailyOriginals / G verifyReviewBatch /
// H makeTakeoverPanelFeedHost().feed() 的同构输出，测试接虚构替身。
// 纯函数、零写、不 import F/G/H 模块（结构鸭子类型对接，主线可独立先合）。
//
// 判绿纪律：缺宿主端口、读取失败、缺/错业务日或标记模拟的来源——
// 绝不产通过类标注；业务日不符的来源整路不进面板。消费无状态：
// 每次产出完整喂数对象，面板整层替换，旧门店/旧身份不残留。
//
// H51C2 逐条证据核对：来源级业务日对得上不代表每条证据都是当日的——
// G 批次可混入他日行（行级 rows[i].batchDay），H 键可自带他日 businessDay。
// 逐条核业务日、主体、任务代次：他日/他主体/旧代次证据整条拒绝（不论裁决）；
// 缺逐条业务日或（给定代次时）缺代次的通过类证据降级未证实，绝不显示通过。

export interface H49VerifyFeedPorts {
  feishu?: () => unknown | Promise<unknown>;
  reviews?: () => unknown | Promise<unknown>;
  takeovers?: () => unknown | Promise<unknown>;
}

export interface H49VerifyFeedReport {
  fed: boolean;
  businessDay: string;
  blocked: string[];
  sources: {feishu: string; reviews: string; takeovers: string};
  simulated: boolean;
  // H51C2：逐条拒收（他日/他主体/旧代次）与通过降级（缺逐条证据依据）计数。
  rejected: {feishu: number; reviews: number; takeovers: number};
  downgraded: {reviews: number; takeovers: number};
}

// H51C2：逐条证据核对上下文。businessDay 之外均可选，由主线上层注入。
export interface H49VerifyFeedContext {
  businessDay?: string;
  // 当前上下文主体（"门店|平台"）；给出时其他主体证据整条拒绝。
  subjects?: readonly string[];
  // 当前任务代次；给出时证据代次须相等，缺代次的通过类证据降级未证实。
  // 未给出时同主体多代次只留最高代次，低代次按旧代次拒绝。
  generation?: number;
}

export interface H49VerifyFeedBuild {
  input: Record<string, unknown>;
  report: H49VerifyFeedReport;
}

const DAY_RE = /^20\d\d-\d\d-\d\d$/;
const str = (v: unknown) => typeof v === "string" ? v.trim() : "";
const rec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): Record<string, unknown>[] => Array.isArray(v) ? v.filter(rec) : [];
const gen = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isInteger(v) && v >= 0) return v;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return Number(v.trim());
  return undefined;
};

// 逐条拒收原因归并计数 → 阻塞说明（只给类别与次数，不上正文）。
function rejectTally() {
  const counts = new Map<string, number>();
  return {
    add(reason: string) { counts.set(reason, (counts.get(reason) ?? 0) + 1); },
    total() { let n = 0; for (const v of counts.values()) n += v; return n; },
    text() { return [...counts.entries()].map(([k, n]) => `${k}×${n}`).join("；"); },
  };
}

// 代次核对：给定上下文代次须相等；未给定时只与同主体最高代次比。
function generationIssue(g: number | undefined, ctxGen: number | undefined, maxGen: number | undefined): "stale" | "ahead" | "missing" | "" {
  if (ctxGen !== undefined) {
    if (g === undefined) return "missing";
    return g < ctxGen ? "stale" : g > ctxGen ? "ahead" : "";
  }
  return g !== undefined && maxGen !== undefined && g < maxGen ? "stale" : "";
}

// F 对账逐渠道阻塞原因与下一步（只读展示口径，不写回、不整改）。
const F_NEXT: Record<string, string> = {
  ok: "—", late: "核迟到原因后确认口径", partial: "补齐缺失字段后重传",
  "empty-sync": "查空回传原因", missing: "补采集原件后重核",
  duplicate: "清理重复原件留唯一行", "date-mismatch": "核原件营业日与键一致",
  permission: "开通飞书读取权限后重核", unreadable: "修复读回链路后重核",
};
const F_BLOCK: Record<string, string> = {
  late: "原件采集晚于截止", partial: "字段不齐", "empty-sync": "回传为空",
  missing: "当日无原件", duplicate: "同键多行", "date-mismatch": "原件营业日不符",
  permission: "飞书权限不足", unreadable: "读回失败",
};
const H_NEXT: Record<string, string> = {
  pass: "—", rejected: "按驳回原因整改后重核", unverified: "补齐联验缺项证据",
};

// 1742C：逐源模拟标记检测（F/G/H 同规）——标志位非 undefined/null/false
// 或 source 含模拟词（英文单词边界 + 中文「模拟/虚构/假数据」）即视为模拟源。
// 任一路标模拟 → 整层仅展示不采信。与 prism-verify-feed-isolation 同语义，
// 此处内联保持消费层零依赖。mockingbird 等单词组合不误伤。
const SIM_TOKENS = new Set([
  "simulate", "simulated", "simulation",
  "mock", "mocked", "mocks", "fixture", "fixtures", "fake", "stub",
]);
const SIM_CJK = /模拟|虚构|假数据/;
function simSourceHit(source: string): boolean {
  if (SIM_CJK.test(source)) return true;
  return source
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((t) => SIM_TOKENS.has(t));
}

// H51C1：深层扫描——嵌套数组/对象里的 simulated 真值、任意层级 source/
// sourceKind 命中模拟词（如 evidence.source="mock-readback"）都计标记。
// 深度限制 6 层 + 循环引用保护；生产字段值本身不做全文扫描，只认键名。
const SIM_SCAN_KEYS = new Set(["source", "sourcekind"]);
function scanSimDeep(value: unknown, depth: number, seen: Set<object>): boolean {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (seen.has(value as object)) return false;
  seen.add(value as object);
  if (Array.isArray(value)) {
    return value.some((item) => scanSimDeep(item, depth + 1, seen));
  }
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    const lk = key.toLowerCase();
    if ((lk === "simulated" || lk === "simulatedonly") && v !== undefined && v !== null && v !== false) return true;
    if (SIM_SCAN_KEYS.has(lk) && typeof v === "string" && simSourceHit(v)) return true;
    if (v !== null && typeof v === "object" && scanSimDeep(v, depth + 1, seen)) return true;
  }
  return false;
}

function carriesMarker(value: Record<string, unknown>): boolean {
  return scanSimDeep(value, 0, new Set());
}

async function resolvePort(fn: (() => unknown | Promise<unknown>) | undefined): Promise<{missing?: true; error?: string; value?: unknown}> {
  if (!fn) return {missing: true};
  try {
    return {value: await fn()};
  } catch (e) {
    return {error: e instanceof Error ? e.message : String(e)};
  }
}

export async function buildH49VerifyFeedInput(
  ports: H49VerifyFeedPorts,
  opts: H49VerifyFeedContext = {},
): Promise<H49VerifyFeedBuild> {
  const blocked: string[] = [];
  const sources = {feishu: "未接入", reviews: "未接入", takeovers: "未接入"};
  const days = new Set<string>();
  if (opts.businessDay && DAY_RE.test(opts.businessDay)) days.add(opts.businessDay);
  const roster = Array.isArray(opts.subjects) && opts.subjects.length ? new Set(opts.subjects.map((x) => str(x))) : null;
  const ctxGen = gen(opts.generation);
  const rejected = {feishu: 0, reviews: 0, takeovers: 0};
  const downgraded = {reviews: 0, takeovers: 0};

  // ---- F：飞书原件对账 ----
  let feishuOut: {channels: Record<string, unknown>[]} | null = null;
  let fSimulated = false;
  const f = await resolvePort(ports.feishu);
  if (f.missing) {
    blocked.push("F对账：宿主端口未接入，不显示对账结论");
  } else if (f.error) {
    sources.feishu = "读取失败";
    blocked.push(`F对账：宿主读取失败（${f.error}），不显示通过`);
  } else if (!rec(f.value) || !Array.isArray((f.value as {channels?: unknown}).channels)) {
    sources.feishu = "结构不符";
    blocked.push("F对账：输出结构不符（缺 channels），不采信");
  } else {
    const day = str((f.value as {businessDay?: unknown}).businessDay);
    if (!DAY_RE.test(day)) {
      sources.feishu = "缺业务日";
      blocked.push("F对账：缺业务日依据，整路不显示通过");
    } else if (opts.businessDay && day !== opts.businessDay) {
      sources.feishu = "业务日不符";
      blocked.push(`F对账：业务日 ${day} 与当前上下文 ${opts.businessDay} 不符，整路剔除`);
    } else {
      days.add(day);
      fSimulated = carriesMarker(f.value as Record<string, unknown>);
      if (fSimulated) blocked.push("F对账：来源标记模拟，仅展示不采信");
      const fTally = rejectTally();
      const channels = arr((f.value as {channels?: unknown}).channels).filter((ch) => {
        const loc = rec(ch.locator) ? ch.locator : {};
        const chDay = str(loc.businessDay);
        if (chDay && chDay !== day) { fTally.add(`业务日 ${chDay}≠${day}`); return false; }
        if (roster && !roster.has(`${str(loc.store)}|${str(loc.platform)}`)) { fTally.add("非当前主体"); return false; }
        return true;
      }).map((ch) => {
        const loc = rec(ch.locator) ? ch.locator : {};
        const status = str(ch.status) || "unknown";
        return {
          locator: {store: str(loc.store), platform: str(loc.platform)},
          status, late: ch.late === true,
          missingFields: Array.isArray(ch.missingFields) ? ch.missingFields : [],
          detail: str(ch.detail) || undefined,
          day,
          blockReason: F_BLOCK[status] ?? (status === "ok" ? "" : `状态 ${status}`),
          nextStep: F_NEXT[status] ?? "人工复核",
        };
      }).filter((ch) => ch.locator.store && ch.locator.platform);
      feishuOut = {channels};
      rejected.feishu = fTally.total();
      if (rejected.feishu) blocked.push(`F对账：拒绝旧证据 ${rejected.feishu} 渠道（${fTally.text()}），不显示`);
      sources.feishu = channels.length ? `已接入 ${channels.length} 渠道` : "已接入（无渠道）";
    }
  }

  // ---- G：评价批次核验 ----
  let reviewsOut: {entries: Record<string, unknown>[]} | null = null;
  let gSimulated = false;
  const g = await resolvePort(ports.reviews);
  if (g.missing) {
    blocked.push("G评价：宿主端口未接入，不显示评价结论");
  } else if (g.error) {
    sources.reviews = "读取失败";
    blocked.push(`G评价：宿主读取失败（${g.error}），不显示通过`);
  } else {
    const value = rec(g.value) ? g.value : {};
    const batchDay = str(value.batchDay);
    const entriesRaw = rec(value.reviewsFeed) ? arr((value.reviewsFeed as {entries?: unknown}).entries) : [];
    if (!DAY_RE.test(batchDay)) {
      sources.reviews = "缺业务日";
      blocked.push("G评价：缺批次业务日依据，整路不显示通过");
    } else if (opts.businessDay && batchDay !== opts.businessDay) {
      sources.reviews = "业务日不符";
      blocked.push(`G评价：批次业务日 ${batchDay} 与当前上下文 ${opts.businessDay} 不符，整路剔除`);
    } else if (!entriesRaw.length && !rec(value.reviewsFeed)) {
      sources.reviews = "结构不符";
      blocked.push("G评价：输出结构不符（缺 reviewsFeed），不采信");
    } else {
      days.add(batchDay);
      gSimulated = carriesMarker(value);
      if (gSimulated) blocked.push("G评价：来源标记模拟，仅展示不采信");
      // 逐条证据：reviewsFeed.entries 与 rows 同序一一对应（G 装配契约）；
      // 对不齐时按 门店|平台|评价 主体检索。条目与对应行同时标日期时须一致。
      const rowsRaw = arr(value.rows);
      const subjOf = (x: Record<string, unknown>) => `${str(x.storeId)}|${str(x.platform)}|${str(x.reviewId)}`;
      const gTally = rejectTally();
      const backed = entriesRaw.map((e, i) => {
        const subj = subjOf(e);
        let row: Record<string, unknown> | undefined;
        let ambiguous = false;
        if (rowsRaw.length === entriesRaw.length && subjOf(rowsRaw[i]) === subj) row = rowsRaw[i];
        else {
          const cands = rowsRaw.filter((r) => subjOf(r) === subj);
          const candDays = new Set(cands.map((r) => str(r.batchDay) || str(r.businessDay)));
          if (cands.length && candDays.size === 1) row = cands[0];
          else if (cands.length) ambiguous = true;
        }
        return {e, row, ambiguous, subj, g: gen(e.generation) ?? gen(row?.generation)};
      });
      const gMax = new Map<string, number>();
      for (const b of backed) if (b.g !== undefined) gMax.set(b.subj, Math.max(gMax.get(b.subj) ?? 0, b.g));
      const entries: Record<string, unknown>[] = [];
      let gDown = 0;
      for (const {e, row, ambiguous, subj, g} of backed) {
        const storeId = str(e.storeId), platform = str(e.platform), stage = str(e.stage);
        if (!storeId || !platform || !stage) continue;
        if (rowsRaw.length && !row && !ambiguous) { gTally.add("主体无对应证据行"); continue; }
        if (roster && !roster.has(`${storeId}|${platform}`)) { gTally.add("非当前主体"); continue; }
        // The feed may omit its own day. A supplied day must agree with the source row.
        const entryDay = str(e.batchDay) || str(e.businessDay);
        const sourceDay = str(row?.batchDay) || str(row?.businessDay);
        const eDay = entryDay || sourceDay;
        const batchIds = [value, e, row].map(x => str(x?.batchId)).filter(Boolean);
        const jobIds = [value, e, row].flatMap(x => x
          ? [str(x.jobId), ...(Array.isArray(x.jobIds) ? x.jobIds.map(str) : [])]
          : []).filter(Boolean);
        const conflict = ambiguous || (entryDay && sourceDay && entryDay !== sourceDay)
          || new Set(batchIds).size > 1 || new Set(jobIds).size > 1
          || (gen(e.generation) !== undefined && gen(row?.generation) !== undefined
            && gen(e.generation) !== gen(row?.generation));
        if (conflict) { gTally.add("条目与佐证行的日期、批次或代次冲突"); continue; }
        if (eDay && eDay !== batchDay) { gTally.add(`业务日 ${eDay}≠${batchDay}`); continue; }
        const gi = generationIssue(g, ctxGen, gMax.get(subj));
        if (gi === "stale") { gTally.add("旧代次"); continue; }
        if (gi === "ahead") { gTally.add("代次超前"); continue; }
        const unproven = !DAY_RE.test(eDay) || gi === "missing";
        const downgrade = unproven && stage === "displayed";
        if (downgrade) gDown++;
        entries.push({
          storeId, platform, reviewId: str(e.reviewId),
          stage: downgrade ? "evidence_unverified" : stage,
          stageLabel: downgrade ? (DAY_RE.test(eDay) ? "证据代次未证" : "证据业务日未证") : (str(e.stageLabel) || stage),
          nextStep: downgrade ? "补逐条证据业务日与代次后重核" : str(e.nextStep),
          sendAllowed: !downgrade && e.sendAllowed === true,
          batchDay: DAY_RE.test(eDay) ? eDay : undefined,
        });
      }
      reviewsOut = {entries};
      rejected.reviews = gTally.total();
      downgraded.reviews = gDown;
      if (rejected.reviews) blocked.push(`G评价：拒绝旧证据 ${rejected.reviews} 条（${gTally.text()}），不显示`);
      if (gDown) blocked.push(`G评价：${gDown} 条已展示缺逐条证据业务日/代次，降级未证实`);
      sources.reviews = entries.length ? `已接入 ${entries.length} 键` : "已接入（无键）";
      const missingItems = arr(value.missing).map((m) => str(m.item)).filter(Boolean);
      if (missingItems.length) {
        const counts = new Map<string, number>();
        for (const item of missingItems) counts.set(item, (counts.get(item) ?? 0) + 1);
        blocked.push(`G评价缺项：${[...counts.entries()].map(([k, n]) => `${k}×${n}`).join(" ")}`);
      }
    }
  }

  // ---- H：接管联验 ----
  let takeoversOut: {verdict: string; keys: Record<string, unknown>[]} | null = null;
  let simulated = false;
  let hSource = "";
  const h = await resolvePort(ports.takeovers);
  if (h.missing) {
    blocked.push("H接管：宿主端口未接入，不显示接管结论");
  } else if (h.error) {
    sources.takeovers = "读取失败";
    blocked.push(`H接管：宿主读取失败（${h.error}），不显示通过`);
  } else {
    const value = rec(h.value) ? h.value : {};
    const tk = rec(value.takeovers) ? value.takeovers : null;
    if (!tk || !Array.isArray((tk as {keys?: unknown}).keys)) {
      sources.takeovers = "结构不符";
      blocked.push("H接管：输出结构不符（缺 takeovers.keys），不采信");
    } else {
      hSource = str(value.source);
      simulated = carriesMarker(value);
      // H 键无顶层业务日：参照上下文日，缺省取 F/G 已核来源日。
      const hRef = opts.businessDay && DAY_RE.test(opts.businessDay) ? opts.businessDay : [...days].sort().pop() ?? "";
      const hTally = rejectTally();
      const rawKeys = arr((tk as {keys?: unknown}).keys);
      const keyOf = (k: Record<string, unknown>) => str(k.key) || [str(k.storeId), str(k.platform), str(k.capability)].join("|");
      const hMax = new Map<string, number>();
      for (const k of rawKeys) { const g = gen(k.generation); if (g !== undefined) hMax.set(keyOf(k), Math.max(hMax.get(keyOf(k)) ?? 0, g)); }
      let hDown = 0;
      const keys: Record<string, unknown>[] = [];
      for (const k of rawKeys) {
        const key = keyOf(k);
        if (!key || key === "||") continue;
        const [kStore = "", kPlatform = "", kCap = ""] = key.split("|");
        const storeId = str(k.storeId) || kStore, platform = str(k.platform) || kPlatform, capability = str(k.capability) || kCap;
        if (str(k.key) && `${storeId}|${platform}|${capability}` !== str(k.key)) { hTally.add("键与主体字段不符"); continue; }
        if (roster && !roster.has(`${storeId}|${platform}`)) { hTally.add("非当前主体"); continue; }
        const kDay = str(k.businessDay);
        if (kDay && hRef && kDay !== hRef) { hTally.add(`业务日 ${kDay}≠${hRef}`); continue; }
        const gi = generationIssue(gen(k.generation), ctxGen, hMax.get(key));
        if (gi === "stale") { hTally.add("旧代次"); continue; }
        if (gi === "ahead") { hTally.add("代次超前"); continue; }
        const reasons = arr(k.reasons).map((r) => ({code: str(r.code), message: str(r.message)})).filter((r) => r.code || r.message);
        let verdict = str(k.verdict) || "unknown";
        // 纵深防御：裁决 pass 但理由含缺项标记 → 降级未证实，绝不显示通过。
        if (verdict === "pass" && reasons.some((r) => /missing/i.test(r.code + " " + r.message))) verdict = "unverified";
        if (verdict === "pass" && (!DAY_RE.test(kDay) || gi === "missing")) {
          verdict = "unverified";
          hDown++;
          reasons.unshift(DAY_RE.test(kDay)
            ? {code: "missing-evidence-generation", message: "缺逐键任务代次，不显示通过"}
            : {code: "missing-evidence-business-day", message: "缺逐键证据业务日，不显示通过"});
        }
        keys.push({
          key, storeId, platform, capability,
          verdict,
          recoveryPath: str(k.recoveryPath) || "none",
          reasons,
          blockReason: verdict === "pass" ? "" : reasons.slice(0, 2).map((r) => r.message || r.code).filter(Boolean).join("；"),
          nextStep: H_NEXT[verdict] ?? "人工复核",
          businessDay: DAY_RE.test(kDay) ? kDay : undefined,
          generation: gen(k.generation),
        });
      }
      rejected.takeovers = hTally.total();
      downgraded.takeovers = hDown;
      if (rejected.takeovers) blocked.push(`H接管：拒绝旧证据 ${rejected.takeovers} 键（${hTally.text()}），不显示`);
      if (hDown) blocked.push(`H接管：${hDown} 键通过缺逐键证据业务日/代次，降级未证实`);
      // 顶层裁决随逐键核对收敛：有拒收/降级或剩余键非全通过时不保留 pass。
      const tkVerdict = str(tk.verdict) || "unknown";
      const allPass = keys.length > 0 && keys.every((k) => k.verdict === "pass") && !rejected.takeovers;
      takeoversOut = {verdict: tkVerdict === "pass" && !allPass ? "unverified" : tkVerdict, keys};
      sources.takeovers = keys.length ? `已接入 ${keys.length} 键` : "已接入（无键）";
      if (simulated) blocked.push("H接管：来源标记模拟，仅展示不采信");
    }
  }

  simulated = simulated || fSimulated || gSimulated;
  if (days.size > 1) blocked.push(`三路业务日不一致（${[...days].join("/")}），请按最新业务日重新核验`);
  const businessDay = opts.businessDay && DAY_RE.test(opts.businessDay) ? opts.businessDay : [...days].sort().pop() ?? "";
  const input: Record<string, unknown> = {
    businessDay,
    blocked,
    source: hSource || "verify-feed-consumer",
    simulated,
    simulatedOnly: simulated,
  };
  if (feishuOut) input.feishu = feishuOut;
  if (reviewsOut) input.reviews = reviewsOut;
  if (takeoversOut) input.takeovers = takeoversOut;
  return {
    input,
    report: {
      fed: !!(feishuOut || reviewsOut || takeoversOut),
      businessDay,
      blocked,
      sources,
      simulated,
      rejected,
      downgraded,
    },
  };
}
