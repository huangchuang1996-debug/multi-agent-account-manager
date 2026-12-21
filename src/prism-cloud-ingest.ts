// Ledger entry for 02 cloud-route results. Only runner results whose identity
// check passed, and whose environment still matches the registered inventory,
// enter the verified set. Legacy side-chat receipts stay "未核身份".
import { ledgerKey, readLedger, saveLedger } from "./prism-business-data";
import type { PeopleReport } from "./prism-business-advisor";
import { advisorRouteDecisionFromInventory, partitionFrozenAdvisorRows, selectAdvisorEnvironment } from "./prism-cloud-routes";
import { runCloudRoute, type CloudDriver, type CloudExecutorAuthority, type CloudRouteResult, type CloudRouteTask, type VerifiedPeopleRow } from "./prism-cloud-runner";
import { sameMerchant, type CloudEnvironment } from "./prism-cloud-guard";
import { teamGate } from "./prism-team";
import type { ManagerSnapshot } from "./types";

export type Admission = { added: VerifiedPeopleRow[]; quarantined: {row: VerifiedPeopleRow; reason: string}[]; replayed: number };
const sameValues = (a: VerifiedPeopleRow, b: VerifiedPeopleRow) => a.people === b.people && a.newSaves === b.newSaves && a.newReviews === b.newReviews;

export function admitCloudRows(result: CloudRouteResult, environments: CloudEnvironment[], existing: VerifiedPeopleRow[], now: number): Admission {
  const out: Admission = {added: [], quarantined: [], replayed: 0};
  const confirmed = result.status === "verified" && result.trace.some(step => step.seen === "identity" && step.decision.reason === "confirmed");
  for (const row of result.rows) {
    const reject = (reason: string) => out.quarantined.push({row, reason});
    if (!confirmed || row.identity !== "verified") { reject("未通过运行器身份复核"); continue; }
    const selected = selectAdvisorEnvironment(row.store, environments, now);
    const env = selected.environment;
    if (selected.ambiguous || !env) { reject("门店未登记唯一云电脑环境"); continue; }
    if (env.alias !== row.environment || env.persistentId !== row.persistentId) { reject("跨环境回执：结果环境与登记环境不符"); continue; }
    const decision = advisorRouteDecisionFromInventory(row.store, row.platform, environments, now);
    if (decision.status === "identity_conflict" || !sameMerchant(row.store, env.brand)) {
      reject("错店：结果门店与登记品牌不符"); continue;
    }
    if (decision.status !== "ready") { reject("路由当前不可采集：" + ("reason" in decision ? decision.reason : "未知状态")); continue; }
    const prior = [...existing, ...out.added].find(r => r.store === row.store && r.platform === row.platform && r.day === row.day && r.requestId === row.requestId);
    if (prior) {
      if (sameValues(prior, row)) out.replayed++;
      else reject("同一请求数值冲突，保留原记录");
      continue;
    }
    out.added.push(row);
  }
  return out;
}

export function ingestCloudRouteResult(s: ManagerSnapshot, result: CloudRouteResult, now = Date.now()): Admission {
  const gate = teamGate(s);
  if (gate.teamMode || !gate.canAdmin) throw Error("请在本机个人模式核对 02 云电脑回执");
  const key = ledgerKey(s);
  const d = readLedger(s);
  const admitted = admitCloudRows(result, d.cloudEnvironments ?? [], d.cloudVerified ?? [], now);
  const lease = result.lease;
  if (admitted.added.length || lease) {
    if (admitted.added.length) d.cloudVerified = [...(d.cloudVerified ?? []), ...admitted.added];
    if (lease) d.cloudLeases = [...(d.cloudLeases ?? []).filter(l => !(l.taskId === lease.taskId && l.acquiredAt === lease.acquiredAt)), lease].slice(-30);
    saveLedger(s, key, d);
  }
  return admitted;
}

export async function collectCloudRoute(
  s: ManagerSnapshot, driver: CloudDriver, task: Omit<CloudRouteTask, "id" | "seat">, clock: () => number,
  authority: CloudExecutorAuthority,
): Promise<{result: CloudRouteResult; admitted: Admission}> {
  const d = readLedger(s);
  const selected = selectAdvisorEnvironment(task.store, d.cloudEnvironments ?? [], clock());
  const none: Admission = {added: [], quarantined: [], replayed: 0};
  if (selected.ambiguous || !selected.environment) {
    return {result: {status: "rejected", reason: "门店未登记唯一云电脑环境", rows: [], trace: []}, admitted: none};
  }
  const result = await runCloudRoute(driver, {
    task: {...task, id: [task.requestId, task.store, task.platform].join("/"), seat: "02"},
    environment: selected.environment, leases: d.cloudLeases ?? [], clock, authority,
  });
  return {result, admitted: ingestCloudRouteResult(s, result, clock())};
}

// Verified rows are re-partitioned on every read, so a later identity conflict freezes them.
export function mergeVerifiedPeople(legacy: PeopleReport[], prior: PeopleReport[], verified: VerifiedPeopleRow[], environments: CloudEnvironment[], now = Date.now()) {
  const shown = partitionFrozenAdvisorRows(verified, environments, now).accepted;
  const keys = new Set(shown.map(r => [r.store, r.platform, r.day].join("/")));
  const superseded = legacy.filter(r => keys.has([r.store, r.platform, r.day].join("/")));
  return {
    people: [...legacy.filter(r => !superseded.includes(r)), ...shown] as PeopleReport[],
    priorPeople: [...prior, ...superseded],
  };
}
