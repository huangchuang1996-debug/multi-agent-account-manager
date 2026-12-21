// H51Z2 统一单元格规则：正式日报原表读取（宿主 hive_lark_list 读口）与
// 文件导出解析（CLI）共用同一判定，杜绝两条路径口径分叉。
// 纪律：只判不改——不回填查询日、不截断、不猜多值；判不了即拒。

// 正式写入方唯一来源标记（与 reconcileReceipt「外来写入」判定同一常量）。
export const DAILY_CONTROLLED_SOURCE = "prism-controlled";

const SIM_RE = /mock|simulat|fake|dummy|demo|sample|fixture|synthetic|test|模拟|虚构|演示|样例|测试/i;

// 原件行号：必须为非空字符串、无首尾空白、仅字母数字下划线连字符；
// null/undefined/数字/"null"/"undefined"/空白一律非法——绝不 String() 洗白。
export function strictRecordId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (!v || v !== v.trim()) return null;
  if (v === "null" || v === "undefined") return null;
  return /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
function calendarDay(y: number, m: number, d: number): string | null {
  if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

// 业务日单元格：
//  · 数字=飞书日期字段毫秒时间戳（安全整数、2000-2099 区间）→ 北京时间日历日；
//  · 文本=YYYY-MM-DD 或 YYYY/MM/DD，可带 时间 后缀；整串须完全匹配，
//    「2026-12-199」「2026-12-19x」之类不得截断冒充；须为真实日历日；
//  · 单元素数组取唯一元素；多元素/对象/空 → null（日期不明不算当日证据）。
const DAY_TEXT_RE = /^(20\d\d)[-/](\d\d?)[-/](\d\d?)(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:?\d\d)?)?$/;
export function strictDayCell(v: unknown): string | null {
  if (Array.isArray(v)) return v.length === 1 ? strictDayCell(v[0]) : null;
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v) || v < 946_684_800_000 || v > 4_102_444_800_000) return null;
    const t = new Date(v + 8 * 3600_000);
    return calendarDay(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  if (typeof v !== "string") return null;
  const m = DAY_TEXT_RE.exec(v.trim());
  return m ? calendarDay(+m[1], +m[2], +m[3]) : null;
}

// 指标单元格：非负安全整数为有效值（零保留）；null/undefined/空串=缺值；
// 其余（负数、小数、NaN、数字串、对象）=非法——非法与缺值分开报，不互相冒充。
export type MetricVerdict = {kind: "value"; value: number} | {kind: "missing"} | {kind: "invalid"; reason: string};
export function strictMetricCell(v: unknown): MetricVerdict {
  if (v === null || v === undefined || v === "") return {kind: "missing"};
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return {kind: "value", value: v};
  if (typeof v === "number") return {kind: "invalid", reason: v < 0 ? "负数" : "非安全整数"};
  return {kind: "invalid", reason: "非数值"};
}

// 定位文本单元格（门店/平台）：字符串取 trim；文本段数组拼接；
// 多选/多值数组（元素为独立值）→ 多值歧义，返回全部候选供归属判定。
export type TextVerdict = {kind: "text"; text: string} | {kind: "multi"; candidates: string[]} | {kind: "empty"};
export function strictTextCell(v: unknown): TextVerdict {
  if (v === null || v === undefined) return {kind: "empty"};
  if (typeof v === "string") return v.trim() ? {kind: "text", text: v.trim()} : {kind: "empty"};
  if (typeof v === "number") return {kind: "text", text: String(v)};
  if (Array.isArray(v)) {
    if (!v.length) return {kind: "empty"};
    // 富文本段 [{text:…},…]：同一值的分段，拼接为一个值
    if (v.every((s) => s && typeof s === "object" && !Array.isArray(s) && typeof (s as {text?: unknown}).text === "string")) {
      const t = v.map((s) => (s as {text: string}).text).join("").trim();
      return t ? {kind: "text", text: t} : {kind: "empty"};
    }
    const vals = v.map((s) => strictTextCell(s));
    if (vals.length === 1) return vals[0];
    const cands = [...new Set(vals.flatMap((x) => x.kind === "text" ? [x.text] : x.kind === "multi" ? x.candidates : []))];
    return cands.length === 1 ? {kind: "text", text: cands[0]} : cands.length ? {kind: "multi", candidates: cands} : {kind: "empty"};
  }
  if (typeof v === "object" && typeof (v as {text?: unknown}).text === "string") return strictTextCell((v as {text: string}).text);
  return {kind: "empty"};
}

// 来源判定：仅正式写入方标记可确认；空=来源不明；模拟类标记=模拟；其余=外来/人工写入。
export type SourceVerdict = {ok: true} | {ok: false; reason: string};
export function strictSourceCell(v: unknown): SourceVerdict {
  const t = strictTextCell(v);
  if (t.kind === "empty") return {ok: false, reason: "来源不明（空）"};
  if (t.kind === "multi") return {ok: false, reason: "来源多值歧义"};
  if (t.text === DAILY_CONTROLLED_SOURCE) return {ok: true};
  if (SIM_RE.test(t.text)) return {ok: false, reason: `模拟来源（${t.text.slice(0, 32)}）`};
  return {ok: false, reason: `非正式写入方来源（${t.text.slice(0, 32)}）`};
}
