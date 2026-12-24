import type { AccountKey, AccountRecord, ManagerSnapshot, PrismMember } from "./types";
import { accountKeyId, availablePrismAccount, effectivePrismMembers, memberRoleId } from "./prism-team";
import {
  merchantExecutorSeat, merchantOwnerLabel, merchantTenPaths, recaptureAllowed, recaptureBlockReason,
  REVIEW_SEAT, seatAliasPattern, SUMMARY_SEAT,
} from "./prism-c24-g05-duty";

export type RosterPick = { key: string; label: string };
export type StoreExecutor = {
  store: string; seat: string; owner: string; pick: RosterPick | null; note: string;
  recapture: boolean; recaptureNote: string;
};
export type ActionRoster = {
  executor: RosterPick | null; reviewer: RosterPick | null; executorNote: string; reviewerNote: string;
  summary: RosterPick | null; summaryNote: string; executors: StoreExecutor[];
};

// Same 02 seat pattern the daily feed uses to find the collecting account.
const opsAlias = seatAliasPattern(SUMMARY_SEAT);
const auditAlias = /^\d{2}\s*[·.、 -]\s*.*(?:独立主审|主审)/;
const opsDuty = (m: PrismMember) => memberRoleId(m) === "merchant-ops" || /商家经营|门店经营|五店经营/.test(m.name + " " + m.title);
const auditDuty = (m: PrismMember) => memberRoleId(m) === "audit" || m.positionId === "reviewer" || /独立主审/.test(m.title);
const seatDuty = (seat: string, m: PrismMember) => {
  if (seat === "02") return opsDuty(m);
  if (seat === "07") return /江南公社/.test(m.name + " " + m.title);
  if (seat === "08") return /海屿季/.test(m.name + " " + m.title);
  if (seat === "09") return /芝小官/.test(m.name + " " + m.title);
  return false;
};

function pickSeat(
  s: ManagerSnapshot, seat: string, members: PrismMember[], accounts: AccountRecord[],
  find: (k: AccountKey | null) => AccountRecord | undefined,
  usable: (a?: AccountRecord) => a is AccountRecord,
  pick: (a: AccountRecord, m?: PrismMember) => RosterPick,
): {pick: RosterPick | null; note: string} {
  const bound = members.find(m => seatDuty(seat, m) && m.account);
  if (bound) {
    const a = find(bound.account);
    if (usable(a)) return {pick: pick(a, bound), note: ""};
    return {pick: null, note: seat + " " + merchantOwnerLabel(seat === "02" ? "苏杭汇" : seat === "07" ? "江南公社" : seat === "08" ? "海屿季" : "芝小官").slice(3) + "绑定的账号暂不可用"};
  }
  const alias = seatAliasPattern(seat);
  const a = accounts.find(row => row.providerId === "muse" && alias.test(row.alias) && usable(row));
  if (a) return {pick: pick(a), note: ""};
  return {pick: null, note: "未找到可用的 " + seat + " 执行账号"};
}

// Read-only: candidates come from saved member bindings or seat aliases. Never rebinds or persists.
export function businessActionRoster(s: ManagerSnapshot): ActionRoster {
  const accounts = s.accounts ?? [];
  const members = effectivePrismMembers(s);
  const find = (k: AccountKey | null) => k ? accounts.find(a => accountKeyId(a) === accountKeyId(k)) : undefined;
  const usable = (a?: AccountRecord): a is AccountRecord => !!a && availablePrismAccount(s, a);
  const pick = (a: AccountRecord, m?: PrismMember): RosterPick => ({ key: accountKeyId(a), label: m ? m.name + " · " + m.title + "（" + a.alias + "）" : a.alias });

  // 汇总接收人固定 02；智库默认执行人仍取 02，避免把分店执行席误派成拍板默认人。
  let executor: RosterPick | null = null, executorNote = "";
  const opsMember = members.find(m => opsDuty(m) && m.account);
  if (opsMember) {
    const a = find(opsMember.account);
    if (usable(a)) executor = pick(a, opsMember);
    else executorNote = "02 商家经营绑定的账号暂不可用";
  } else {
    const a = accounts.find(a => a.providerId === "muse" && opsAlias.test(a.alias) && usable(a));
    if (a) executor = pick(a);
    else executorNote = "未找到可用的 02 商家经营账号";
  }
  const summary = executor;
  const summaryNote = executorNote;

  let reviewer: RosterPick | null = null, reviewerNote = "";
  const auditMembers = members.filter(m => auditDuty(m) && m.account);
  const bound = auditMembers.map(m => ({ m, a: find(m.account) }));
  const aliasSeats = accounts.filter(a => auditAlias.test(a.alias)).map(a => ({ m: undefined, a }));
  const pool = bound.length ? bound : aliasSeats;
  const independent = pool.find(({ a }) => usable(a) && accountKeyId(a!) !== executor?.key);
  if (independent) reviewer = pick(independent.a!, independent.m);
  else if (pool.some(({ a }) => a && executor && accountKeyId(a) === executor.key)) reviewerNote = "独立主审与执行人绑定同一账号，不能自审";
  else if (pool.length) reviewerNote = "独立主审绑定的账号暂不可用";
  else reviewerNote = "独立主审未绑定账号";

  const seatCache = new Map<string, {pick: RosterPick | null; note: string}>();
  const seatOf = (seat: string) => {
    const hit = seatCache.get(seat);
    if (hit) return hit;
    const found = seat === "02" ? {pick: summary, note: summaryNote} : pickSeat(s, seat, members, accounts, find, usable, pick);
    seatCache.set(seat, found);
    return found;
  };
  const stores = [...new Set(merchantTenPaths.map(p => p.location))];
  const executors: StoreExecutor[] = stores.map(store => {
    const seat = merchantExecutorSeat(store);
    const owner = merchantOwnerLabel(store);
    if (!seat) {
      return {store, seat: "", owner, pick: null, note: "未安排执行席", recapture: false, recaptureNote: recaptureBlockReason({hasAccount: false, assigned: false})};
    }
    const found = seatOf(seat);
    const gate = {hasAccount: !!found.pick, assigned: true, paused: false, pending: false};
    return {
      store, seat, owner, pick: found.pick, note: found.note,
      recapture: recaptureAllowed(gate), recaptureNote: recaptureBlockReason(gate),
    };
  });
  return { executor, reviewer, executorNote, reviewerNote, summary, summaryNote, executors };
}

export function rosterLines(r: ActionRoster | undefined) {
  const roster = r ?? { executor: null, reviewer: null, executorNote: "未读取到岗位绑定", reviewerNote: "未读取到岗位绑定", summary: null, summaryNote: "未读取到岗位绑定", executors: [] };
  const summary = roster.summary ?? roster.executor;
  const summaryNote = roster.summaryNote || roster.executorNote;
  const executorLines = (roster.executors ?? []).map(row =>
    row.pick ? row.store + " 执行 " + row.owner + "：" + row.pick.label
      : row.store + " 执行 " + row.owner + "：" + (row.note || "无账号") + "，" + (row.recaptureNote || "不造补采"),
  );
  return {
    executor: roster.executor ? "执行人候选：" + roster.executor.label + "（待主理人拍板）"
      : "执行人候选：" + (roster.executorNote.startsWith("未找到") ? roster.executorNote : "未找到可用的 02 商家经营账号（" + roster.executorNote + "）") + "，请在成员与账号设置核对；本页不改绑",
    reviewer: roster.reviewer ? "独立复核人候选：" + roster.reviewer.label + "（与执行人为不同账号）"
      : "独立复核人候选：缺少可用独立主审（" + roster.reviewerNote + "），拍板前须补齐；不由执行席自审，不改用总控或其他席位",
    summary: summary ? "汇总接收人：" + SUMMARY_SEAT + " " + summary.label
      : "汇总接收人：" + SUMMARY_SEAT + " 未找到可用账号（" + (summaryNote || "未绑定") + "）",
    executors: executorLines.length ? executorLines.join("；") : "实际执行人：未读取到分店分工",
    reviewSeat: REVIEW_SEAT + " 独立主审",
    executorMissing: !roster.executor,
    reviewerMissing: !roster.reviewer,
  };
}
