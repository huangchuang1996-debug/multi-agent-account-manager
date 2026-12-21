// H48 主线运行时装配: 为八席闭环面板注入真实 D 知识桥接。
// 边界: 传输与审批仍是虚构替身(未注入真实外发);知识事件经桥接真实写入,
// 隔离验收用 localStorage 持久化——明示非正式业务存储,飞书 store 接通后切换。

import { createKnowledgeService, type KnowledgeSearchInput, type KnowledgeService, type KnowledgeStore, type ModelContextResult, type StoredRecord } from "./prism-knowledge";
import { createH48KnowledgeSink } from "./prism-h48-knowledge-bridge";
import type { H48KnowledgeSink } from "./prism-h48-loop";

const LS_KEY = "h48-knowledge-isolation-v1";

/** 隔离验收用本地 store: localStorage 持久化,重启不丢。
 *  定位明示: 这不是正式业务存储——正式存储是飞书多维表格(H48-D 接口第 0 节)。
 *  仅用于无飞书授权期的闭环演练,数据不进生产。 */
export function createLocalIsolationStore(): KnowledgeStore {
  const load = (): StoredRecord[] => {
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem(LS_KEY) : null;
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  };
  const save = (rows: StoredRecord[]) => {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(LS_KEY, JSON.stringify(rows));
    } catch {
      /* 存储满或不可用时静默——调用方仍拿到内存态结果,不落盘不伪造持久 */
    }
  };
  return {
    async read(kind, idemKey) {
      return load().find((r) => r.kind === kind && r.idemKey === idemKey) ?? null;
    },
    async write(kind, idemKey, data, expectedRevision) {
      const rows = load();
      const idx = rows.findIndex((r) => r.kind === kind && r.idemKey === idemKey);
      const revision = (idx >= 0 ? rows[idx].revision : 0) + 1;
      if (idx >= 0 && rows[idx].revision !== expectedRevision) {
        throw new Error(`revision_conflict: expected ${expectedRevision} actual ${rows[idx].revision}`);
      }
      const rec: StoredRecord = { kind, idemKey, revision, data, updatedAt: Date.now() };
      if (idx >= 0) rows[idx] = rec; else rows.push(rec);
      save(rows);
      return { revision };
    },
    async readback(kind, idemKey) {
      return load().find((r) => r.kind === kind && r.idemKey === idemKey) ?? null;
    },
    async list(kind) {
      return load().filter((r) => r.kind === kind);
    },
  };
}

let cachedService: KnowledgeService | null = null;
let cachedSink: H48KnowledgeSink | null = null;
let wiredService: KnowledgeService | null = null;

function h48KnowledgeService(): KnowledgeService {
  if (wiredService) return wiredService;
  if (!cachedService) cachedService = createKnowledgeService({ store: createLocalIsolationStore() });
  return cachedService;
}

/** 主线装配：注入正式知识服务（如可信宿主 service()）后，sink 写入与读回出口共用正式链路；
 *  不传或传 null 时保持隔离验收 store。注入即重建 sink，不改授权与写入语义。 */
export function wireH48KnowledgeService(service: KnowledgeService | null) {
  wiredService = service ?? null;
  cachedSink = null;
}

/** 面板用知识 sink: D service(隔离 store)+C 桥接。单例——面板 session 共享同一知识态。 */
export function h48KnowledgeSink(): H48KnowledgeSink {
  if (!cachedSink) cachedSink = createH48KnowledgeSink({ service: h48KnowledgeService() });
  return cachedSink;
}

/** 主线只读消费出口: 与 sink 共用同一 D service,经原检索入口按主体授权取引用。
 *  只读——剥离 usageTask,聊天检索不写使用关系;主体须由调用方按可信身份构造。 */
export async function h48KnowledgeContext(input: KnowledgeSearchInput): Promise<ModelContextResult> {
  const { usageTask: _usageTask, ...read } = input as KnowledgeSearchInput & { usageTask?: unknown };
  return h48KnowledgeService().buildModelContext(read);
}

/** 测试/重置用 */
export function resetH48KnowledgeSink() {
  cachedSink = null;
  cachedService = null;
  wiredService = null;
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(LS_KEY);
  } catch {
    /* ignore */
  }
}
