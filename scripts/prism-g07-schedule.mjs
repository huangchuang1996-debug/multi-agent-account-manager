#!/usr/bin/env node
// G07 phone collect retry tick. Fixture/offline by default. Never talks to a device.
import { readFileSync, writeFileSync } from "node:fs";
import {
  restoreG07RetryLedger,
  serializeG07RetryLedger,
  tickG07PhoneRetries,
} from "../src/prism-g07-collect-session.ts";

const args = process.argv.slice(2);
const inputPath = args[args.indexOf("--in") + 1];
const outPath = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;
const persist = args.includes("--persist");
if (!inputPath || inputPath.startsWith("--")) {
  console.error("usage: node --experimental-strip-types scripts/prism-g07-schedule.mjs --in ledger.json [--out out.json] [--persist]");
  process.exit(2);
}
const raw = JSON.parse(readFileSync(inputPath, "utf8"));
const tasks = restoreG07RetryLedger(raw);
const result = tickG07PhoneRetries(tasks, raw.observations ?? {}, raw.executorId ?? "local");
const ledger = serializeG07RetryLedger(result.tasks);
const payload = { ...result, ledger, realDeviceVerified: false };
const text = JSON.stringify(payload, null, 2);
if (outPath) writeFileSync(outPath, text);
if (persist) {
  writeFileSync(inputPath, JSON.stringify({
    executorId: raw.executorId ?? "local",
    tasks: ledger.tasks,
    observations: raw.observations ?? {},
  }, null, 2));
}
console.log(text);
