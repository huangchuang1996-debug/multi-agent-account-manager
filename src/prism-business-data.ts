import { validRecord } from "./prism-recovery";
import { saveWithRecovery } from "./prism-recovery-panel";
import type { OpsRecord } from "./prism-business-records";
import type { DiagMoney } from "./prism-live-ads-diagnosis";
import { businessDay, dayMs, postId, previousDay, sameChannel } from "./prism-business-collector";
export { businessDay, channelKey, header, isSensitive, label, latest, metricKey, newMetrics, parseMetrics, postId, previousDay, sameChannel } from "./prism-business-collector";
import type { Social } from "./prism-business-social";
import type { CompetitorReview, CompetitorSample } from "./prism-mobile-competitor";
import type { RankSample } from "./prism-business-history";
import type { CloudEnvironment, CloudLease } from "./prism-cloud-guard";
import type { VerifiedPeopleRow } from "./prism-cloud-runner";
import type { ManagerSnapshot } from "./types";
import { teamGate } from "./prism-team";

// Local records are intentionally absent from ManagerSnapshot, group context, exports and dispatch.
export interface Channel { store:string; platform:string; alias:string }
export interface Metric extends Channel {
  day:string; post:string; source:string; captured:string; definition:string;
  daily?:{kind:"chat"|"manual";scope:"门店"|"作品";message?:string};
  coverage:string; views:number|null; saves:number|null; comments:number|null;
}
export interface Asset {
  id:string; group:string; name:string; kind:string; version:number; body:string; at:number;
  file?: {name:string; bytes:number; hash:string};
}
export interface Receipt { post:string; actual:number; checked:number; evidence:string; excerpt:string }
export interface Campaign extends Channel {
  id:string; group:string; goal:string; owner:string; asset:string; order:string;
  publish:number; review:number; receipt?:Receipt;
  findings:{at:number; conclusion:string; action:string; evidence:string; next:number}[];
}
export interface FormalBatch {key:string;revision:number;at:number;day:string;source:string;records:unknown[];missing:unknown[];fingerprint?:string;message?:string}
export interface Ledger { records?:OpsRecord[]; liveAdsMoney?:DiagMoney[]; extraChannels?:{store:string;platforms:string[]}[]; extraStores?:string[]; social?:Social[]; competitorSamples?:CompetitorSample[]; competitorReviews?:CompetitorReview[]; rankSamples?:RankSample[]; cloudEnvironments?:CloudEnvironment[]; cloudVerified?:VerifiedPeopleRow[]; cloudLeases?:CloudLease[]; formalReports?:{day:string;report:unknown}[]; formalInbox?:unknown[]; formalBatches?:FormalBatch[]; revision:number; metrics:Metric[]; assets:Asset[]; plans:Campaign[] }
export const blankLedger = ():Ledger => ({revision:0,metrics:[],assets:[],plans:[]});
export function ledgerKey(s:ManagerSnapshot) {
  const gate = teamGate(s);
  if (gate.teamMode && !gate.role) return "";
  const actor = gate.teamMode
    ? [s.teamSession!.username,gate.role,[...s.teamSession!.projectIds || []].sort(),[...gate.positions].sort()]
    : ["single"];
  return "prism:business:v1:"+JSON.stringify([s.localDeviceId || "",...actor]);
}
export function readLedger(s:ManagerSnapshot):Ledger {
  const key=ledgerKey(s);
  if (!key) return blankLedger();
  const raw=localStorage.getItem(key);
  if (raw===null) return blankLedger();
  if(!validRecord(key,raw))throw Error("本机经营记录异常，请在连接中心核对副本");
  const data:Ledger=JSON.parse(raw);
  return data;
}
export function saveLedger(s:ManagerSnapshot,key:string,data:Ledger) {
  if (!key || ledgerKey(s)!==key || !teamGate(s).canWrite) throw Error("身份或权限变化，请重新打开页面");
  if (readLedger(s).revision!==data.revision) throw Error("本机记录已更新，请刷新后重新核对");
  const raw=JSON.stringify({...data,revision:data.revision+1});
  try {
    return saveWithRecovery(key,raw);
  } catch { throw Error("本机保存或回读失败，请检查存储空间并核对最新记录"); }
}
export function rate(m:Metric) {
  return m.coverage==="完整" && m.views && m.saves!==null ? m.saves/m.views*100 : null;
}
export function observation(m:Metric,base:Metric|undefined,now=Date.now()) {
  if (m.coverage!=="完整") return m.coverage+" · 不作比较";
  if (rate(m)===null) return m.views===0 ? "零曝光 · 无法计算" : "指标缺失";
  if (!base || !sameChannel(m,base) || m.post!==base.post || previousDay(m.day)!==base.day) return m.daily?.scope==="门店"?"缺少同店同平台前一日基线":"缺少同作品前一日基线";
  if (base.definition!==m.definition) return "口径变化 · 暂停比较";
  const b=rate(base);
  if (b===null) return "基线不完整或零曝光";
  const diff=rate(m)!-b;
  const stale=now-Date.parse(m.captured)>3*dayMs || m.day<previousDay(previousDay(businessDay(now)));
  return (stale?"历史观察 · ":"")+(diff===0?"持平":(diff>0?"上升 ":"下降 ")+Math.abs(diff).toFixed(2)+" 个百分点");
}
export function registerReceipt(plans:Campaign[],p:Campaign,r:Receipt,now=Date.now()) {
  postId(r.post);
  if (!Number.isSafeInteger(r.actual) || r.actual<=0 || r.actual>r.checked || !Number.isSafeInteger(r.checked) || r.checked>now || !r.excerpt.trim() || !r.evidence.trim()) throw Error("请核对原帖时间、内容与凭证");
  if (p.receipt || plans.some(x=>x.platform===p.platform && x.receipt?.post===r.post)) throw Error("该计划或平台作品已登记，请勿重复");
  p.receipt=r;
}

// 1133C: 正式批次信封——主线经 02 正式批次接入/回执 或文件导入进入，
// 按业务键(batchId 或内容哈希)+revision 幂等回放；旧版本与同版本不覆盖，
// 演练/未授权信封在规范化阶段排除。
export const FORMAL_BATCH_SCHEMA = "business-formal-batch-v1";
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const cleanStr = (v: unknown) => typeof v === "string" ? v.trim() : "";
const BATCH_DAY = /^20\d\d-\d\d-\d\d$/;
function stableHash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}
export function normalizeFormalBatch(raw: unknown, opts: {message?: string; at?: number} = {}): {ok: true; batch: FormalBatch} | {ok: false; reason: string} {
  if (!isObj(raw)) return {ok: false, reason: "not-object"};
  if (raw.schema !== FORMAL_BATCH_SCHEMA) return {ok: false, reason: "bad-schema"};
  if (raw.authorized === false) return {ok: false, reason: "unauthorized"};
  if (raw.simulated === true || raw.rehearsal === true || raw.drill === true) return {ok: false, reason: "simulated"};
  const records = Array.isArray(raw.records) ? raw.records.filter(isObj) : [];
  const missing = Array.isArray(raw.missing) ? raw.missing.filter(isObj) : [];
  const day = cleanStr(raw.day);
  const revision = Number.isSafeInteger(raw.revision) && Number(raw.revision) >= 0 ? Number(raw.revision) : 0;
  const batchId = cleanStr(raw.batchId);
  const key = batchId || ("hash:" + stableHash(JSON.stringify({day, records, missing})));
  const fingerprint = stableHash(JSON.stringify({day, source: cleanStr(raw.source), records, missing}));
  return {ok: true, batch: {key, revision, at: opts.at ?? Date.now(), day: BATCH_DAY.test(day) ? day : "", source: cleanStr(raw.source), records, missing, fingerprint, message: opts.message}};
}
export function upsertFormalBatch(d: Ledger, batch: FormalBatch): "added" | "replaced" | "deduped" | "conflict" {
  const list = d.formalBatches ?? [];
  const i = list.findIndex(b => b.key === batch.key);
  if (i < 0) { d.formalBatches = [...list, batch].slice(-50); return "added"; }
  const old = list[i];
  if (batch.revision < old.revision) return "deduped";
  // 同版本号不同内容是冲突：保留已入账版本并显式报冲突，不用旧数据覆盖也不静默吞掉。
  if (batch.revision === old.revision) {
    if (batch.fingerprint && old.fingerprint && batch.fingerprint !== old.fingerprint) return "conflict";
    return "deduped";
  }
  const next = [...list];
  next[i] = {...batch, at: batch.at || old.at};
  d.formalBatches = next;
  return "replaced";
}
// 1245C: 正式批次入账→运营中心刷新——bindBusiness 注册回调；
// 旁聊同步与程序化入口共用，微任务合并去重，deduped/conflict 不通知。
let formalBatchListener: (() => void) | undefined;
let formalBatchFlush = false;
export function setFormalBatchListener(fn: (() => void) | undefined) { formalBatchListener = fn; }
export function notifyFormalBatch() {
  if (!formalBatchListener || formalBatchFlush) return;
  formalBatchFlush = true;
  queueMicrotask(() => { formalBatchFlush = false; formalBatchListener?.(); });
}
