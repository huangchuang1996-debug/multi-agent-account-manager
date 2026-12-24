/** M4-D24 云端宿主——经营页云端投影的状态容器与刷新编排。
 * 内存投影不落盘;读取时刻与源采集时刻分列;失败如实留存供界面回显;
 * 20 页封顶截断如实提示;按需刷新,不随切店自动全量重读。 */

import { dedupeFacts, fetchCloudProjection, fetchM57Projection, type CloudProjection, type M57Projection } from "./prism-cloud-bridge";
import type { CloudInvoke } from "./prism-cloud-lark";

export type CloudHostState = {
  projection: CloudProjection | null;
  /** M57 专业项目投影——采样与全量经营分开,独立状态位 */
  m57: M57Projection | null;
  refreshing: boolean;
  lastReadAt: string;
  lastError: string;
  truncatedTables: string[];
};

let state: CloudHostState = { projection: null, m57: null, refreshing: false, lastReadAt: "", lastError: "", truncatedTables: [] };
// 代际防护——身份切换后旧异步结果丢弃,不污染新身份视图
let generation = 0;

export function cloudHostState(): CloudHostState {
  return state;
}

/** 动态业务月份——云端月库按 品牌·YYYY-MM·门店运营 命名,取当前业务月 */
export function cloudMonth(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export async function refreshCloudProjection(invoke: CloudInvoke | undefined): Promise<CloudHostState> {
  if (state.refreshing) return state; // 防重入——重复点击不并发外呼
  const gen = generation;
  state = { ...state, refreshing: true, lastError: "" };
  try {
    const [projection, m57] = await Promise.all([fetchCloudProjection(invoke, cloudMonth()), fetchM57Projection(invoke)]);
    projection.facts = dedupeFacts(projection.facts);
    if (gen !== generation) return state; // 身份已切换——丢弃旧异步结果
    state = { projection, m57, refreshing: false, lastReadAt: new Date().toISOString(), lastError: "", truncatedTables: projection.truncatedTables ?? [] };
  } catch (e) {
    if (gen !== generation) return state;
    state = { ...state, refreshing: false, lastError: e instanceof Error ? e.message : String(e) };
  }
  return state;
}

/** 身份切换清空+代际递增——旧投影与在途结果一并作废 */
export function invalidateCloudHost(): void {
  generation++;
  state = { projection: null, m57: null, refreshing: false, lastReadAt: "", lastError: "", truncatedTables: [] };
}

/** 测试重置——验收脚本专用,生产不调用 */
export function resetCloudHost(): void {
  generation++;
  state = { projection: null, m57: null, refreshing: false, lastReadAt: "", lastError: "", truncatedTables: [] };
}
