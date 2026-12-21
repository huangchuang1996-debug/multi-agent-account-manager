#!/usr/bin/env node
// H51D1 可回读入口（D 线修正版）：统一真实命令输出与文件读取的导出映射，
// 空日期/缺行号/负数/错误封装拒绝；保留平铺矩阵与行对象数组兼容。
// 纪律：纯只读——不写飞书、不发评、不外发；
//   本脚本不构造也不替换 ports.feishu——主线 1b6febe 版强制替换绕过正式宿主是缺陷，
//   文件读口必须由主线经正式宿主注入通道接线（F 负责宿主），本脚本只产出已校验行与待核裁决。
//
// 用法：
//   node scripts/h49-verify-feed-entry.mjs --day 2026-12-19 \
//     [--feishu <日报原表导出.json>] [--reviews <评价批次输入.json>] \
//     [--takeovers <接管快照.json>] [--pending <待核项.json> --pending-export <同feishu导出>]
//
// 输入形态（统一映射）：
//   原生命令封装 {ok:true,data:{fields,data,record_id_list}}、平铺矩阵 {fields,data,record_id_list}、
//   行对象数组——三者同一归一；文本段数组单元格照常取值。
// H51Z2 统一入口（主线）：文件只作 hive_lark_list 读口的数据源，经正式宿主
//   createH49ProductionVerifyPorts → buildH49VerifyFeedInput 与面板同一路径产出核验结论；
//   不替换 ports.feishu、不另写对账。整份文件=一次完整读取（invokes 计数回显）。
// 输出：stdout 单个 JSON {day, feedRows?, feedForm?, feed, report, verdict, invokes, pending?, reviews?, takeovers?}；
// 退出码 0=完成（裁决看 verdict），2=参数或输入校验拒绝（消息含行号定位），
//        3=指定 --require-pass 且裁决非 confirmed。

import { readFileSync } from "node:fs";
import { build } from "esbuild";

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i]] = process.argv[i + 1];
const need = (k) => { if (!args[k]) { console.error("缺参数 " + k); process.exit(2); } return args[k]; };
const day = need("--day");
if (!/^20\d\d-\d\d-\d\d$/.test(day)) { console.error("--day 须为 YYYY-MM-DD"); process.exit(2); }

// 每个输入只读一次（/dev/stdin 等管道不可重读；也保证"一份导出=一次完整读取"）。
const readCache = new Map();
const readJson = (p) => {
  if (readCache.has(p)) return readCache.get(p);
  try { const v = JSON.parse(readFileSync(p, "utf8")); readCache.set(p, v); return v; }
  catch (e) { console.error(`读取失败 ${p}: ${e.message}`); process.exit(2); }
};
const fatal = (msg) => { console.error(msg); process.exit(2); };

const bundle = await build({
  stdin: { contents: `
    export { parseFeishuDailyExport, ExportParseError } from "./src/prism-knowledge-export-rows";
    export { verifyPendingDailyReportRows } from "./src/prism-knowledge-daily-report-verify";
    export { createH49ProductionVerifyPorts, h49DailyExpectations } from "./src/prism-h49-verify-host";
    export { buildH49VerifyFeedInput } from "./src/prism-verify-feed-consumer";
  `, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
});
const m = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const parsedCache = new Map();
const parseExport = (file) => {
  if (parsedCache.has(file)) return parsedCache.get(file);
  try { const v = m.parseFeishuDailyExport(readJson(file)); parsedCache.set(file, v); return v; }
  catch (e) {
    if (e instanceof m.ExportParseError || /行|封装/.test(String(e?.message ?? ""))) fatal(`导出校验拒绝 ${file}: ${e.message}`);
    throw e;
  }
};

const out = { day };

// ---- 日报原表导出：归一化已校验行（供主线正式宿主注入，不替换 ports.feishu）----
if (args["--feishu"]) {
  const parsed = parseExport(args["--feishu"]);
  out.feedRows = parsed.rows.map((r) => ({
    recordId: r.recordId, store: r.store, platform: r.platform, businessDay: r.businessDay,
    key3: r.key3, metrics: r.metrics, frozen: r.frozen,
    ...(r.source ? { source: r.source } : {}),
    ...(r.revision !== undefined ? { revision: r.revision } : {}),
    ...(r.capturedAt !== undefined ? { capturedAt: r.capturedAt } : {}),
  }));
  out.feedForm = parsed.form;
}

// ---- 评价批次/接管快照：原样透传（宿主侧各自契约校验，本入口不代判）----
if (args["--reviews"]) out.reviews = readJson(args["--reviews"]);
if (args["--takeovers"]) out.takeovers = readJson(args["--takeovers"]);

// ---- H51Z2 统一入口：三路经正式宿主端口（与面板 consumeVerify 同一生产代码）----
// 飞书：已校验行还原为 hive_lark_list 原生载荷（原始单元格值不改写），宿主按统一规则
// 严核行号/业务日/来源/指标；文件只读一次，宿主同轮十渠道共享单次读取。
let invokes = 0;
const deps = { businessDay: () => day, expected: m.h49DailyExpectations };
if (args["--feishu"]) {
  const parsed = parseExport(args["--feishu"]);
  const fields = [];
  for (const r of parsed.rows) for (const k of Object.keys(r.raw)) {
    if (k !== "recordId" && k !== "记录ID" && !fields.includes(k)) fields.push(k);
  }
  const payload = { ok: true, data: {
    fields,
    data: parsed.rows.map((r) => fields.map((f) => r.raw[f] ?? null)),
    record_id_list: parsed.rows.map((r) => r.recordId),
  } };
  deps.dailyTable = { baseToken: "file", tableId: "file" };
  deps.invoke = async (cmd) => {
    if (cmd !== "hive_lark_list") throw new Error(`文件读口仅支持 hive_lark_list（收到 ${cmd}）`);
    invokes++;
    return payload;
  };
}
if (out.reviews !== undefined) deps.loadReviewBatch = async () => out.reviews;
if (out.takeovers !== undefined) {
  deps.loadTakeoverSnapshots = async () => Array.isArray(out.takeovers) ? out.takeovers : [out.takeovers];
  deps.takeoverSource = "h49-verify-feed-entry";
}
const ports = m.createH49ProductionVerifyPorts(deps);
// 只读采样：记录宿主端口同一次输出供裁决（不替换实现、不二次读取）。
let feishuOut = null;
const hostFeishu = ports.feishu;
ports.feishu = async () => (feishuOut = await hostFeishu());
const built = await m.buildH49VerifyFeedInput(ports, { businessDay: day });
out.feed = built.input;
out.report = built.report;
out.invokes = invokes;
// 裁决：仅当飞书路已接入、十渠道全 ok、F 路无任何阻断时为 confirmed；否则不确认。
const fs0 = feishuOut?.summary ?? null;
out.feishuSummary = fs0;
out.verdict = args["--feishu"] && fs0 && fs0.total > 0 && fs0.ok === fs0.total
  && !built.report.blocked.some((b) => b.startsWith("F")) ? "confirmed" : "not-confirmed";

// ---- 待核消费：统一映射后的行做 scan3/readById 只读查证 ----
if (args["--pending"]) {
  if (!args["--pending-export"]) fatal("--pending 须配 --pending-export");
  const parsed = parseExport(args["--pending-export"]);
  const rows = parsed.rows;
  const items = readJson(args["--pending"]);
  if (!Array.isArray(items)) fatal("--pending 须为待核项数组");
  const port = {
    async scan3(q, cursor) {
      const off = cursor ? Number(cursor) : 0;
      const matched = rows.filter((r) => r.store === q.store && r.platform === q.platform && r.businessDay === q.businessDay);
      return { rows: matched.slice(off, off + 200), next: off + 200 < matched.length ? String(off + 200) : null };
    },
    async readById(recordId) { return rows.find((x) => x.recordId === recordId) ?? null; },
  };
  out.pending = await m.verifyPendingDailyReportRows(items, port, { limit: 200 });
}

console.log(JSON.stringify(out, null, 1));
if (args["--require-pass"] === "1" && out.verdict !== "confirmed") process.exit(3);
