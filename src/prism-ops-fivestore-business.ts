// R76-1222-F02 五店机经营工单 → 既有正式经营批次桥。
// 只在03独立复核通过后被 H48 闭环调用；本桥不重核业务事实，
// 而是把已核验记录交给 receiveBusinessFormalBatch 的既有幂等/冲突/脱敏管线。

import { receiveBusinessFormalBatch } from "./prism-business-formal";
import { ledgerKey, readLedger } from "./prism-business-data";
import type { ManagerSnapshot } from "./types";
import type { OpsFiveStoreBusinessRecord } from "./prism-ops-fivestore";

export interface OpsFiveStoreBusinessSinkResult {
  status: "written" | "deduped";
  stored: number;
}

export interface OpsFiveStoreBusinessSink {
  ingestOpsBusinessRecord(record: OpsFiveStoreBusinessRecord): Promise<OpsFiveStoreBusinessSinkResult> | OpsFiveStoreBusinessSinkResult;
}

function batchInput(record: OpsFiveStoreBusinessRecord) {
  // batchId 绑定统一任务号，revision 绑定当前修订版；同一事件幂等回放 dedupe，
  // 同任务新版可替换，旧版/同版不同指纹由既有批次管线拒绝或保留冲突。
  return {
    schema: "business-formal-batch-v1",
    batchId: `ops-fivestore:${record.taskId}`,
    revision: record.revision,
    day: record.day,
    source: "ops-fivestore",
    records: [record],
    missing: [],
  };
}


type ArtifactIndexEntry = {artifactHash: string; batchKey: string; revision: number};

function artifactIndexStorageKey(snapshot: ManagerSnapshot) {
  const key = ledgerKey(snapshot);
  return key ? `prism:f02:ops-artifact-index:v1:${encodeURIComponent(key)}` : "";
}

function readArtifactIndex(snapshot: ManagerSnapshot): ArtifactIndexEntry[] {
  const key = artifactIndexStorageKey(snapshot);
  if (!key) return [];
  const raw = localStorage.getItem(key);
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("五店机原件哈希索引损坏，已阻断经营入账");
  }
  if (!Array.isArray(parsed)) throw new Error("五店机原件哈希索引不是数组，已阻断经营入账");
  return parsed.map((item) => {
    const record = item as Partial<ArtifactIndexEntry>;
    if (!record || typeof record !== "object" || typeof record.artifactHash !== "string" || !/^[a-f0-9]{64}$/i.test(record.artifactHash) || typeof record.batchKey !== "string" || !record.batchKey.trim() || !Number.isSafeInteger(record.revision) || Number(record.revision) < 1) {
      throw new Error("五店机原件哈希索引条目不可信，已阻断经营入账");
    }
    return {artifactHash: record.artifactHash.toLowerCase(), batchKey: record.batchKey, revision: Number(record.revision)};
  });
}

function writeArtifactIndex(snapshot: ManagerSnapshot, entries: ArtifactIndexEntry[]) {
  const key = artifactIndexStorageKey(snapshot);
  if (!key) throw new Error("经营者身份存储键不可用，不能登记原件哈希索引");
  const unique = new Map<string, ArtifactIndexEntry>();
  for (const entry of entries) unique.set(`${entry.artifactHash}:${entry.batchKey}:${entry.revision}`, entry);
  localStorage.setItem(key, JSON.stringify([...unique.values()].sort((a, b) => `${a.artifactHash}:${a.batchKey}:${a.revision}`.localeCompare(`${b.artifactHash}:${b.batchKey}:${b.revision}`))));
}

function assertArtifactHashNotReused(snapshot: ManagerSnapshot, record: OpsFiveStoreBusinessRecord) {
  const expectedBatchKey = `ops-fivestore:${record.taskId}`;
  const wantedHash = record.artifactHash.toLowerCase();
  for (const entry of readArtifactIndex(snapshot)) {
    if (entry.artifactHash === wantedHash && (entry.batchKey !== expectedBatchKey || entry.revision !== record.revision)) {
      throw new Error(`原件哈希已在批次 ${entry.batchKey} 修订 ${entry.revision} 登记，禁止复用原件哈希二次入账`);
    }
  }
  const ledger = readLedger(snapshot);
  for (const batch of ledger.formalBatches ?? []) {
    for (const item of batch.records ?? []) {
      if (!item || typeof item !== "object") continue;
      const rawHash = (item as {artifactHash?: unknown}).artifactHash;
      const existing = typeof rawHash === "string" ? rawHash.toLowerCase() : "";
      if (existing && existing === wantedHash && (batch.key !== expectedBatchKey || batch.revision !== record.revision)) {
        throw new Error(`原件哈希已在批次 ${batch.key} 修订 ${batch.revision} 入账，禁止复用原件哈希二次入账`);
      }
    }
  }
}

function ensureArtifactIndexed(snapshot: ManagerSnapshot, record: OpsFiveStoreBusinessRecord) {
  const batchKey = `ops-fivestore:${record.taskId}`;
  const artifactHash = record.artifactHash.toLowerCase();
  const entries = readArtifactIndex(snapshot);
  if (entries.some((entry) => entry.artifactHash === artifactHash && entry.batchKey === batchKey && entry.revision === record.revision)) return;
  entries.push({artifactHash, batchKey, revision: record.revision});
  writeArtifactIndex(snapshot, entries);
}

export function createOpsFiveStoreBusinessSink(
  snapshot: ManagerSnapshot,
  options: {now?: () => number} = {},
): OpsFiveStoreBusinessSink {
  return {
    ingestOpsBusinessRecord(record) {
      const now = options.now?.() ?? Date.now();
      assertArtifactHashNotReused(snapshot, record);
      const result = receiveBusinessFormalBatch(snapshot, batchInput(record), now);
      if (result.action === "conflict" || result.action === "rejected") {
        throw new Error(`经营正式批次未入账：${result.action}`);
      }
      ensureArtifactIndexed(snapshot, record);
      return {
        status: result.action === "deduped" ? "deduped" : "written",
        stored: result.stored,
      };
    },
  };
}
