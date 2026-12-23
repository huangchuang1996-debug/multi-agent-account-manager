// 独立 OS 进程邮件台账执行器:文件存储 + 纯函数台账(read→op→write)。
// 用法: node mail-ledger-os-child.mjs <bundlePath> <op> <ledgerFile> [argsJson]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [, , bundlePath, op, ledgerFile, argsJson] = process.argv;
const args = argsJson ? JSON.parse(argsJson) : {};

function fileStorage(file) {
  let data = {};
  if (existsSync(file)) {
    try { data = JSON.parse(readFileSync(file, "utf8")); } catch { data = {}; }
  }
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: (k) => { delete data[k]; },
    flush: () => writeFileSync(file, JSON.stringify(data), "utf8"),
  };
}

const KEY = "ledger";
const ledger = await import(pathToFileURL(bundlePath).href);
const storage = fileStorage(ledgerFile);

function load(nowMs) {
  const r = ledger.readMailLedger(storage, KEY);
  if (r.status === "accepted") return r.ledger;
  if (r.status === "empty") return ledger.emptyMailLedger(nowMs ?? Date.now());
  throw new Error("ledger load failed: " + r.status);
}
function save(l) {
  ledger.writeMailLedger(storage, KEY, l, Date.now());
  storage.flush();
}

const out = { op, ok: false };
try {
  const nowMs = args.nowMs ?? Date.now();
  if (op === "upsert") {
    const cur = load(nowMs);
    const r = ledger.upsertMailOrder(cur, args.order, nowMs);
    save(r.ledger);
    out.outcome = r.outcome;
    out.ok = true;
  } else if (op === "mark-sent") {
    const cur = load(nowMs);
    const r = ledger.markMailOrderSent(cur, args.orderId, nowMs);
    save(r.ledger);
    out.outcome = r.outcome;
    out.ok = true;
  } else if (op === "scan") {
    const cur = load(nowMs);
    const r = ledger.scanMessagesForReceipts(cur, args.messages ?? [], nowMs);
    save(r.ledger);
    out.matched = r.matched;
    out.ok = true;
  } else if (op === "merge-from") {
    // 实际同步调用:读取另一进程台账文件,确定性合并进本机台账
    const otherStorage = fileStorage(args.otherFile);
    const otherR = ledger.readMailLedger(otherStorage, KEY);
    if (otherR.status !== "accepted" && otherR.status !== "empty") throw new Error("other ledger unreadable: " + otherR.status);
    const other = otherR.status === "accepted" ? otherR.ledger : ledger.emptyMailLedger(nowMs);
    const cur = load(nowMs);
    const r = ledger.mergeMailLedgers(cur, other, nowMs);
    save(r.ledger);
    out.ok = true;
  } else if (op === "summary") {
    const cur = load(nowMs);
    out.orders = cur.orders.map((o) => ({ id: o.id, stage: o.stage, ownerKey: o.ownerKey, deviceId: o.deviceId, brief: o.brief, repliedAt: o.repliedAt ?? 0, ...(o.attachments ? { attachments: o.attachments } : {}) }));
    out.orphans = cur.orphans.length;
    out.conflicts = cur.conflicts.length;
    out.ok = true;
  }
} catch (err) {
  out.error = String(err && err.message ? err.message : err);
}
process.stdout.write(JSON.stringify(out) + "\n");
