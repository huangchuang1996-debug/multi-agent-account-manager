/** M4-D24 云端只读传输——rust cloud_lark_* 内存 JSON 桥的 TS 封装。
 * 纪律:只读三操作;内存转换不落地;失败如实抛出含原因;invoke 缺失时诚实报宿主不可用。 */

export type CloudInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export class CloudReadError extends Error {
  readonly cmd: string;
  constructor(cmd: string, message: string) {
    super(message);
    this.cmd = cmd;
  }
}

async function call(invoke: CloudInvoke | undefined, cmd: string, args: Record<string, unknown>): Promise<unknown> {
  if (!invoke) throw new CloudReadError(cmd, "宿主命令通道不可用——云端只读接入需要安装版运行");
  try {
    return await invoke(cmd, args);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new CloudReadError(cmd, msg);
  }
}

function parseData(raw: unknown, cmd: string): unknown {
  if (typeof raw !== "string" || !raw.trim()) throw new CloudReadError(cmd, "云端返回为空或非文本");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CloudReadError(cmd, "云端返回非 JSON——未做容错猜测");
  }
  const data = (parsed as { data?: unknown }).data;
  if (data === undefined || data === null) throw new CloudReadError(cmd, "云端返回缺 data 层");
  return data;
}

export type CloudSearchHit = { title: string; token: string; docType: string };
export type CloudTable = { id: string; name: string; recordsCount: number };
export type CloudRecordPage = {
  fields: string[];
  rows: unknown[][];
  recordIds: string[];
};

/** 只读搜索——返回去标签标题+token+类型,非 BITABLE 也如实列出由调用方过滤 */
export async function cloudSearch(invoke: CloudInvoke | undefined, query: string): Promise<CloudSearchHit[]> {
  const data = parseData(await call(invoke, "cloud_lark_search", { query }), "cloud_lark_search") as {
    results?: { title_highlighted?: string; result_meta?: { token?: string; doc_types?: string; icon_info?: string } }[];
  };
  return (data.results ?? []).map((r) => {
    // wiki 嵌入对象:result_meta.token 为 wiki 节点,真实对象 token 在 icon_info——取对象 token 用于 base 直读
    let objToken = "";
    try {
      const icon = JSON.parse(String(r.result_meta?.icon_info ?? "{}")) as { token?: string };
      objToken = String(icon.token ?? "");
    } catch { objToken = ""; }
    return {
      title: String(r.title_highlighted ?? "").replace(/<[^>]+>/g, ""),
      token: objToken || String(r.result_meta?.token ?? ""),
      docType: String(r.result_meta?.doc_types ?? ""),
    };
  }).filter((h) => h.token);
}

/** 只读表清单 */
export async function cloudTables(invoke: CloudInvoke | undefined, baseToken: string): Promise<CloudTable[]> {
  const data = parseData(await call(invoke, "cloud_lark_tables", { baseToken }), "cloud_lark_tables") as {
    tables?: { id?: string; name?: string; records_count?: number }[];
  };
  return (data.tables ?? []).map((t) => ({
    id: String(t.id ?? ""),
    name: String(t.name ?? ""),
    recordsCount: Number(t.records_count ?? 0),
  })).filter((t) => t.id && t.name);
}

/** 只读单页记录——内存矩阵对齐(fields×rows),record_id_list 为云端证据索引 */
export async function cloudRecordPage(
  invoke: CloudInvoke | undefined,
  baseToken: string,
  tableId: string,
  fields: string[],
  limit: number,
  offset: number,
): Promise<CloudRecordPage> {
  const data = parseData(
    await call(invoke, "cloud_lark_records", { baseToken, tableId, fields, limit, offset }),
    "cloud_lark_records",
  ) as { fields?: string[]; data?: unknown[][]; record_id_list?: string[] };
  return {
    fields: Array.isArray(data.fields) ? data.fields.map(String) : [],
    rows: Array.isArray(data.data) ? data.data : [],
    recordIds: Array.isArray(data.record_id_list) ? data.record_id_list.map(String) : [],
  };
}

/** 分页全读——limit 200 内页循环,页数封顶防失控;空页即终 */
export async function cloudRecordsAll(
  invoke: CloudInvoke | undefined,
  baseToken: string,
  tableId: string,
  fields: string[],
  maxPages = 20,
): Promise<CloudRecordPage> {
  const out: CloudRecordPage = { fields: [], rows: [], recordIds: [] };
  for (let page = 0; page < maxPages; page++) {
    const part = await cloudRecordPage(invoke, baseToken, tableId, fields, 200, page * 200);
    if (page === 0) out.fields = part.fields;
    out.rows.push(...part.rows);
    out.recordIds.push(...part.recordIds);
    if (part.rows.length < 200) return out;
  }
  return out;
}
