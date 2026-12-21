import type { AccountKey, AccountRecord, ManagerSnapshot, PrismMember } from "./types";
import { accountKeyId, availablePrismAccount, effectivePrismMembers, memberRoleId } from "./prism-team";

export type RosterPick = { key: string; label: string };
export type ActionRoster = { executor: RosterPick | null; reviewer: RosterPick | null; executorNote: string; reviewerNote: string };

// Same 02 seat pattern the daily feed uses to find the collecting account.
const opsAlias = /^02\s*[·.、 -]\s*.*(?:商家|经营|运营)/;
const auditAlias = /^\d{2}\s*[·.、 -]\s*.*(?:独立主审|主审)/;
const opsDuty = (m: PrismMember) => memberRoleId(m) === "merchant-ops" || /商家经营|门店经营|五店经营/.test(m.name + " " + m.title);
const auditDuty = (m: PrismMember) => memberRoleId(m) === "audit" || m.positionId === "reviewer" || /独立主审/.test(m.title);

// Read-only: candidates come from saved member bindings or seat aliases. Never rebinds or persists.
export function businessActionRoster(s: ManagerSnapshot): ActionRoster {
  const accounts = s.accounts ?? [];
  const members = effectivePrismMembers(s);
  const find = (k: AccountKey | null) => k ? accounts.find(a => accountKeyId(a) === accountKeyId(k)) : undefined;
  const usable = (a?: AccountRecord): a is AccountRecord => !!a && availablePrismAccount(s, a);
  const pick = (a: AccountRecord, m?: PrismMember): RosterPick => ({ key: accountKeyId(a), label: m ? m.name + " · " + m.title + "（" + a.alias + "）" : a.alias });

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
  return { executor, reviewer, executorNote, reviewerNote };
}

export function rosterLines(r: ActionRoster | undefined) {
  const roster = r ?? { executor: null, reviewer: null, executorNote: "未读取到岗位绑定", reviewerNote: "未读取到岗位绑定" };
  return {
    executor: roster.executor ? "执行人候选：" + roster.executor.label + "（待主理人拍板）"
      : "执行人候选：" + (roster.executorNote.startsWith("未找到") ? roster.executorNote : "未找到可用的 02 商家经营账号（" + roster.executorNote + "）") + "，请在成员与账号设置核对；本页不改绑",
    reviewer: roster.reviewer ? "独立复核人候选：" + roster.reviewer.label + "（与执行人为不同账号）"
      : "独立复核人候选：缺少可用独立主审（" + roster.reviewerNote + "），拍板前须补齐；不由执行席自审，不改用总控或其他席位",
    executorMissing: !roster.executor,
    reviewerMissing: !roster.reviewer,
  };
}
