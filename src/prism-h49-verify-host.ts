// 1734M 生产宿主端口工厂：verifyFeedPorts 三路接真实只读宿主函数，
// 消灭「界面只有预览」断点。纪律与消费层一致：
//   · F → reconcileDailyOriginals（复用 hive_lark_list 授权读口，绝不触写路径）
//     H51F1 读取纪律：每轮一次完整分页扫描建三键索引（十渠道≠十次读表）；
//     无原件行号/缺日期/错日/缺门店平台行一律排除出证据；指标须非负安全
//     整数——负值/浮点/NaN 按缺项列名，零为有效值保留；分页不可信即
//     unreadable，绝不截断臆断、绝不部分确认。
//   · G → verifyReviewBatch（真实批次输入由宿主注入；缺源即抛错诚实阻断）
//   · H → makeTakeoverPanelFeedHost（真实快照由宿主注入；缺源即抛错）
// 缺配置/缺数据源/读取失败一律抛错——buildH49VerifyFeedInput 把失败如实
// 显示为「读取失败/未接入」，绝不产通过类标注。零写、不发评、不外发。

import {
  reconcileDailyOriginals, recordKey,
  type FeishuReadPort, type ReconcileExpectation, type StoredRecord,
} from "./prism-feishu-store";
import type { ReviewBatchVerifyInput } from "./prism-review-batch-verify";
import { makeTakeoverPanelFeedHost } from "./prism-takeover-panel-feed";
import { runReviewTerminalAssembly } from "./prism-review-terminal-adapter";
import {
  makeTakeoverVerifyFeedPort, makeTakeoverSnapshotLoader, type TakeoverLoaderInput,
} from "./prism-takeover-loader";
import { advisorRoutes } from "./prism-cloud-routes";
import {
  DAILY_CONTROLLED_SOURCE, strictDayCell, strictMetricCell, strictRecordId,
  strictSourceCell, strictTextCell,
} from "./prism-daily-cell-rules";
import type { H49VerifyFeedPorts } from "./prism-verify-feed-consumer";

export type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export interface H49DailyTableTarget { baseToken: string; tableId: string }

export interface H49VerifyHostDeps {
  invoke?: InvokeFn;
  // 业务日解析：默认北京时间前一日（日报口径）。
  businessDay?: () => string;
  // F：正式日报原表目标——未配置则 feishu 端口抛错（消费层显示未接入）。
  dailyTable?: H49DailyTableTarget | (() => H49DailyTableTarget | null);
  // F：当日对账期望（门店×平台×业务日定位三要素+应有指标字段）。
  expected?: (businessDay: string) => ReconcileExpectation[];
  // G：真实评价批次输入装载器——主线宿主注入；缺省抛错不虚构。
  loadReviewBatch?: () => Promise<ReviewBatchVerifyInput>;
  // H：真实接管事件快照装载器——主线宿主注入；缺省抛错不虚构。
  loadTakeoverSnapshots?: () => Promise<unknown[]>;
  // H51H1：完整三源实证收集器（快照+探测+渠道观察）——注入即走全证据端口；
  // 未注入时退化为快照通道。缺源/失败直通面板「读取失败/未接入」，绝不虚构。
  collectTakeoverEvidence?: () => Promise<TakeoverLoaderInput> | TakeoverLoaderInput;
  // H：快照来源标记（写进 feed.source，模拟标记会被消费层拦截）。
  takeoverSource?: string;
}

const DAY_RE = /^20\d\d-\d\d-\d\d$/;
const beijingYesterday = (): string => {
  const now = new Date(Date.now() + 8 * 3600_000); // 北京时间
  now.setUTCDate(now.getUTCDate() - 1);
  return now.toISOString().slice(0, 10);
};

// 正式日报原表六列契约（与 DAILY_REPORT_COLUMNS/TRIPLE 一致）。
const DC = { store: "门店", platform: "平台", businessDay: "业务日期" } as const;
const DMETRICS = ["曝光人数", "新增收藏", "新增评价"] as const;
const DCAPTURED = "采集时间";
const DSOURCE = "来源";

interface LarkMatrix { fields: string[]; rows: unknown[][]; ids: unknown[] }

// 读口载荷结构严核：ok 非 true、缺 fields/data 矩阵、行非数组——整读不可信。
// 行号保留原值（不 String() 洗白 null/空白），逐行交 strictRecordId 判定。
function matrixOf(raw: unknown): LarkMatrix & { hasMore: boolean } {
  const d = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
    ok?: unknown; data?: { fields?: unknown; data?: unknown; record_id_list?: unknown; has_more?: unknown; skipped_lines?: unknown };
  };
  if (!d || typeof d !== "object") throw new Error("hive_lark_list 返回结构不符——不显示通过");
  if (d.ok !== true) throw new Error(`hive_lark_list 返回失败（ok=${String(d.ok)}）——不显示通过`);
  const inner = d.data;
  if (!inner || typeof inner !== "object" || !Array.isArray(inner.fields) || !Array.isArray(inner.data))
    throw new Error("hive_lark_list 返回缺 fields/data 矩阵——不显示通过");
  if (inner.data.some((r) => !Array.isArray(r)))
    throw new Error("hive_lark_list 行非数组——不显示通过");
  // H51Z2：Rust 读口上报的不可解析行——读回不完整，可能漏掉同键重复行，整读不可信。
  if (typeof inner.skipped_lines === "number" && inner.skipped_lines > 0)
    throw new Error(`list_incomplete: 读回含不可解析行 ${inner.skipped_lines} 条——不完整，不显示通过`);
  return {
    fields: (inner.fields as unknown[]).map((f) => String(f)),
    rows: inner.data as unknown[][],
    ids: Array.isArray(inner.record_id_list) ? inner.record_id_list : [],
    hasMore: inner.has_more === true,
  };
}

const PAGE_LIMIT = 200;
const MAX_PAGES = 50;

// H51F1 每轮一次完整分页扫描＋三键索引（十渠道≠十次读表）。
// 分页纪律：has_more 翻页；行号跨页重复/空页续页/超页数上限→抛错
// unreadable——分页不可信绝不截断臆断、绝不部分确认。
async function scanDailyTableOnce(
  invoke: InvokeFn, target: H49DailyTableTarget, day: string,
): Promise<{ fields: string[]; rows: unknown[][]; ids: unknown[] }> {
  const filterJson = JSON.stringify({ logic: "and", conditions: [
    [DC.businessDay, "==", `ExactDate(${day})`],
  ] });
  let fields: string[] | null = null;
  const rows: unknown[][] = [];
  const ids: unknown[] = [];
  const seenIds = new Set<string>();
  for (let offset = 0, page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new Error("list_incomplete: 分页超过上限——读回不完整，不臆断");
    const out = await invoke("hive_lark_list", {
      baseToken: target.baseToken, tableId: target.tableId,
      filterJson, limit: PAGE_LIMIT, offset,
    });
    const m = matrixOf(out);
    if (fields === null) fields = m.fields;
    else if (fields.join("\u0001") !== m.fields.join("\u0001"))
      throw new Error("list_incomplete: 翻页列序不一致——行列对应不可信");
    if (m.rows.length !== m.ids.length)
      throw new Error("list_incomplete: 行号与行数不齐——行身份不可信，不臆断");
    // H51Z2：重复行号（同页或跨页）一律整读不可信；非法行号逐行拒，不在此洗白。
    for (const raw of m.ids) {
      const id = strictRecordId(raw);
      if (!id) continue;
      if (seenIds.has(id))
        throw new Error("list_incomplete: 行号重复——行身份不可信，不截断");
      seenIds.add(id);
    }
    rows.push(...m.rows);
    ids.push(...m.ids);
    if (!m.hasMore) break;
    if (!m.rows.length)
      throw new Error("list_incomplete: 空页却声称 has_more——分页不可信");
    offset += m.rows.length;
  }
  return { fields: fields ?? [], rows, ids };
}

const chanKey = (store: string, platform: string) => `${store}\u0001${platform}`;

interface DayIndex {
  index: Map<string, StoredRecord[]>;   // 门店|平台 → 可确认原件（含异日行，交对账判 date-mismatch）
  rejects: Map<string, string[]>;       // 门店|平台 → 不可确认行原因（该渠道 unreadable）
  global: string[];                     // 无法归属的行——整读不可信
}

// 三键索引（H51Z2 统一规则）：
//  · 门店/平台缺失→无法归属，整读阻断；多值→归入全部候选渠道并拒；
//  · 行号非法/业务日缺失或非法/来源非正式写入方（含模拟、人工、空）/指标非法→
//    该渠道拒（unreadable，原因留痕），不降级为缺项、不冒充通过；
//  · 合法异日行保留其自报日——对账层判 date-mismatch；同键多行保留供判 duplicate。
function buildDayIndex(
  scan: { fields: string[]; rows: unknown[][]; ids: unknown[] },
): DayIndex {
  const { fields, rows, ids } = scan;
  const iStore = fields.indexOf(DC.store);
  const iPlat = fields.indexOf(DC.platform);
  const iDay = fields.indexOf(DC.businessDay);
  const iCap = fields.indexOf(DCAPTURED);
  const iSrc = fields.indexOf(DSOURCE);
  const out: DayIndex = { index: new Map(), rejects: new Map(), global: [] };
  if (rows.length && (iStore < 0 || iPlat < 0 || iDay < 0)) {
    out.global.push("原表缺定位列（门店/平台/业务日期）");
    return out;
  }
  const reject = (k: string, why: string) => {
    const b = out.rejects.get(k);
    if (b) b.push(why); else out.rejects.set(k, [why]);
  };
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const sv = strictTextCell(row[iStore]);
    const pv = strictTextCell(row[iPlat]);
    if (sv.kind === "empty" || pv.kind === "empty") {
      out.global.push(`第${r + 1}行门店/平台缺失——无法归属渠道`);
      continue;
    }
    if (sv.kind === "multi" || pv.kind === "multi") {
      const ss = sv.kind === "text" ? [sv.text] : sv.kind === "multi" ? sv.candidates : [];
      const ps = pv.kind === "text" ? [pv.text] : pv.kind === "multi" ? pv.candidates : [];
      for (const s0 of ss) for (const p0 of ps) reject(chanKey(s0, p0), `第${r + 1}行门店/平台多值歧义`);
      continue;
    }
    const k = chanKey(sv.text, pv.text);
    const why: string[] = [];
    const id = strictRecordId(ids[r]);
    if (!id) why.push("原件行号非法");
    const dayTxt = strictDayCell(row[iDay]);
    if (!dayTxt) why.push("业务日期缺失或非法");
    const src = strictSourceCell(iSrc >= 0 ? row[iSrc] : undefined);
    if (!src.ok) why.push(src.reason);
    const metrics: Record<string, number | null> = {};
    for (const f of DMETRICS) {
      const i = fields.indexOf(f);
      const v = strictMetricCell(i >= 0 ? row[i] : undefined);
      if (v.kind === "invalid") why.push(`${f}${v.reason}`);
      metrics[f] = v.kind === "value" ? v.value : null;
    }
    if (why.length) { reject(k, `第${r + 1}行${why.join("、")}`); continue; }
    const capRaw = iCap >= 0 ? row[iCap] : null;
    const capMs = typeof capRaw === "number" ? capRaw
      : typeof capRaw === "string" ? Date.parse(capRaw) : NaN;
    const rec: StoredRecord = {
      metrics, revision: 0, recordId: id!, businessDay: dayTxt!,
      capturedAt: Number.isFinite(capMs) ? capMs : undefined,
      source: DAILY_CONTROLLED_SOURCE,
    };
    const bucket = out.index.get(k);
    if (bucket) bucket.push(rec); else out.index.set(k, [rec]);
  }
  return out;
}

// hive_lark_list 授权读口：每轮一次完整分页扫描建索引，十渠道共享；
// 逐键查询只命中内存索引，绝不逐渠道读表。只读，write/readback 永不实现。
function dailyTableReadPort(
  invoke: InvokeFn, target: H49DailyTableTarget, day: string,
): FeishuReadPort {
  const byKey = new Map<string, ReconcileExpectation>();
  // 扫描承诺（含失败）缓存于本轮——失败也只读一次，十渠道同报不可读，不逐键重读。
  let scanPromise: Promise<DayIndex> | null = null;
  const ensureIndex = () => scanPromise ??= scanDailyTableOnce(invoke, target, day)
    .then((scan) => buildDayIndex(scan));
  const port: FeishuReadPort = {
    async read(key: string) {
      const rows = await port.list!(key);
      return rows[0] ?? null;
    },
    async list(key: string): Promise<StoredRecord[]> {
      const exp = byKey.get(key);
      if (!exp) return []; // 未登记期望的键——不臆造查询
      const loc = exp.locator;
      const idx = await ensureIndex();
      if (idx.global.length)
        throw new Error(`原表存在无法归属行 ${idx.global.length} 条（${idx.global.slice(0, 2).join("；")}）——整读不可信，不显示通过`);
      const k = chanKey(loc.store, loc.platform);
      const bad = idx.rejects.get(k);
      if (bad?.length)
        throw new Error(`原件不可确认 ${bad.length} 行（${bad.slice(0, 3).join("；")}）——不显示通过`);
      return idx.index.get(k) ?? [];
    },
  };
  // 期望登记：reconcile 每键 list 前先经此映射——由 buildFeishuPort 闭包注入。
  (port as {__expect?: (e: ReconcileExpectation) => void}).__expect =
    (e) => byKey.set(recordKey(e.locator), e);
  return port;
}

// 正式日报原表目标：主理人/宿主在 localStorage 登记 prism.h49.dailyBaseToken /
// prism.h49.dailyTableId 后生效；未登记返回 null——端口诚实报未配置。
export function h49DailyReportTable(): H49DailyTableTarget | null {
  try {
    const b = typeof localStorage !== "undefined" ? localStorage.getItem("prism.h49.dailyBaseToken") : null;
    const t = typeof localStorage !== "undefined" ? localStorage.getItem("prism.h49.dailyTableId") : null;
    return b && t ? { baseToken: b, tableId: t } : null;
  } catch { return null; }
}

// 默认对账期望：02 十渠道（advisorRoutes 五品牌十渠道）× 当日。
// 定位三要素之外的 accountAlias/reportType/metricVersion 为键内常量描述，
// 读口只按 门店/平台/业务日期 过滤——不臆造表结构。
export function h49DailyExpectations(businessDay: string): ReconcileExpectation[] {
  return advisorRoutes.map(([store, platform]) => ({
    locator: {
      store, platform, accountAlias: "main",
      businessDay, reportType: "日报", metricVersion: "v1",
    },
    expectedFields: [...DMETRICS],
  }));
}

export function createH49ProductionVerifyPorts(deps: H49VerifyHostDeps): H49VerifyFeedPorts {
  const businessDay = deps.businessDay ?? beijingYesterday;
  return {
    async feishu() {
      const invoke = deps.invoke;
      if (!invoke) throw new Error("invoke 未注入——飞书对账无宿主通道");
      const target = typeof deps.dailyTable === "function"
        ? deps.dailyTable() : deps.dailyTable;
      if (!target?.baseToken || !target?.tableId)
        throw new Error("正式日报原表目标未配置（baseToken/tableId）——不显示对账结论");
      const day = businessDay();
      if (!DAY_RE.test(day) || strictDayCell(day) !== day) throw new Error("业务日非法：" + day);
      const expected = deps.expected ? deps.expected(day) : [];
      if (!expected.length) throw new Error("当日对账期望为空——无渠道可核，不显示通过");
      for (const e of expected) {
        if (e.locator.businessDay !== day)
          throw new Error(`对账营业日不符：期望 ${e.locator.businessDay} ≠ ${day}`);
      }
      const port = dailyTableReadPort(invoke, target, day) as FeishuReadPort & {
        __expect?: (e: ReconcileExpectation) => void;
      };
      for (const e of expected) port.__expect?.(e);
      const out = await reconcileDailyOriginals(port, day, expected);
      return { businessDay: out.day, channels: out.channels, summary: out.summary };
    },
    // H51Z2（G 装配差异落地）：批次核对 → 终态适配 → 面板只读转写。
    // 纪律：仅 visible_confirmed/manual_replied 算通过；缺平台可见证据/未明/超时
    // 一律降级为面板词表的 status_unknown/conflict，sendAllowed 恒 false——
    // 未知两条只回查，任何路径不触发发送。rejected 进 missing 让消费层阻断可见。
    async reviews() {
      if (!deps.loadReviewBatch)
        throw new Error("本机无评价批次数据源——不显示评价结论");
      const asm = await runReviewTerminalAssembly(deps.loadReviewBatch);
      // H53-DF 复合键关联：平台评价号仅店内唯一——跨店同 reviewId 单键关联
      // 必互相覆盖/错配。键=店|平台|评价（批次内），与终态装配 idKey 同口径；
      // 同键多版本→歧义失败关闭（降级只读回查），绝不任择一条冒充通过。
      const byComposite = new Map<string, typeof asm.terminal.entries>();
      for (const t of asm.terminal.entries) {
        const ck = `${t.storeId}|${t.platform}|${t.reviewId}`;
        const arr = byComposite.get(ck) ?? [];
        arr.push(t);
        byComposite.set(ck, arr);
      }
      const entries = asm.verify.reviewsFeed.entries.map((e) => {
        const cand = byComposite.get(`${e.storeId}|${e.platform}|${e.reviewId}`) ?? [];
        if (cand.length !== 1) {
          // 无匹配或歧义——失败关闭：不得借他人/他版本终态，也不保留原样冒充
          if (!cand.length) return {...e, sendAllowed: false};
          return {
            ...e, stage: "status_unknown", stageLabel: "terminal_ambiguous",
            nextStep: "只读回查", sendAllowed: false,
          };
        }
        const t = cand[0];
        if (t.terminal === "visible_confirmed") return {...e, sendAllowed: false};
        if (t.terminal === "manual_replied" || t.terminal === "unknown_then_visible") {
          return {
            ...e, stage: "skipped",
            stageLabel: t.terminal === "manual_replied" ? "人工已回" : "超时后回查可见",
            nextStep: "已核销，不计本批次通过，禁止重发", sendAllowed: false,
          };
        }
        const hold = t.terminal === "not_visible" || t.terminal === "probe_conflict";
        return {
          ...e,
          stage: hold ? "conflict" : "status_unknown",
          stageLabel: t.terminal,
          nextStep: hold ? "人工处置（证据矛盾/证实不可见）" : "只读回查",
          sendAllowed: false,
        };
      });
      const missing = [...asm.verify.missing];
      for (const t of asm.terminal.entries) {
        if (t.terminal === "visible_confirmed" || t.terminal === "manual_replied" || t.terminal === "unknown_then_visible") continue;
        const hold = t.terminal === "not_visible" || t.terminal === "probe_conflict";
        missing.push({key: t.key, reviewId: t.reviewId, item: hold ? "terminal_conflict" : "terminal_unproven"});
      }
      for (const rj of asm.terminal.rejected)
        missing.push({item: "proof_rejected", reviewId: rj.reviewId ?? ""});
      return {
        ...asm.verify,
        missing,
        reviewsFeed: {entries},
        terminal: asm.terminal,
        pass: asm.pass,
      };
    },
    async takeovers() {
      if (deps.collectTakeoverEvidence)
        return makeTakeoverVerifyFeedPort(deps.collectTakeoverEvidence, {
          writerId: "ops-manager-host",
          source: deps.takeoverSource ?? "h49-verify-host",
        })();
      if (!deps.loadTakeoverSnapshots)
        throw new Error("本机无接管事件数据源——不显示接管结论");
      const loader = makeTakeoverSnapshotLoader(deps.loadTakeoverSnapshots, {writerId: "ops-manager-host"});
      const host = makeTakeoverPanelFeedHost({ source: deps.takeoverSource ?? "h49-verify-host" });
      for (const snap of await loader()) host.ingestSession(snap);
      return host.feed();
    },
  };
}
