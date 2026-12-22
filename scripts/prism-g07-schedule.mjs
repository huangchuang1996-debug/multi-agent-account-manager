#!/usr/bin/env node
// G07 phone collect retry tick. Fixture/offline by default. Never talks to a device.
import { readFileSync, writeFileSync } from "node:fs";
import { tickG07PhoneRetries } from "../src/prism-g07-collect-session.ts";

const args = process.argv.slice(2);
const inputPath = args[args.indexOf("--in") + 1];
const outPath = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;
if (!inputPath || inputPath.startsWith("--")) {
  console.error("usage: node --experimental-strip-types scripts/prism-g07-schedule.mjs --in ledger.json [--out out.json]");
  process.exit(2);
}
const raw = JSON.parse(readFileSync(inputPath, "utf8"));
const result = tickG07PhoneRetries(raw.tasks ?? [], raw.observations ?? {}, raw.executorId ?? "local");
const text = JSON.stringify({ ...result, realDeviceVerified: false }, null, 2);
if (outPath) writeFileSync(outPath, text);
console.log(text);
