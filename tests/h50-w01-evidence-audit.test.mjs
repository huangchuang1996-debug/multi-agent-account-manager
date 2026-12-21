import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync, statSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {dirname, join} from "node:path";
import * as audit from "../scripts/h50-w01-evidence-audit.mjs";

// H50-W01 离线合成测试：仅五店十渠道固定名单与非财务三项指标，不触网、不读真实数据、不写业务文件。
const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "scripts", "h50-w01-evidence-audit.mjs");
const DAY = "2026-12-19";
const CAP = "2026-12-20T09:30+08:00";
const AT = Date.parse(CAP);
const NOW = Date.parse("2026-12-20T10:00:00+08:00");
const EXPECTED_ROUTES = [
  ["苏杭汇", "抖音来客"], ["苏杭汇", "美团经营宝"],
  ["江南公社", "抖音来客"], ["江南公社", "美团经营宝"],
  ["海屿季", "抖音来客"], ["海屿季", "美团经营宝"],
  ["芝小官", "抖音来客"], ["芝小官", "美团经营宝"],
  ["PARTYKING星悦里", "抖音来客"], ["PARTYKING钜潮荟", "抖音来客"],
];
const rec = (store, platform, over = {}) => ({
  store, platform, day: DAY, captured: CAP, at: AT,
  kind: "bot-confirmed", sourceKind: "collection", seat: "02", appId: "cli_test", accountId: "ou_" + store,
  evidenceRef: `ev-${store}-${platform}`, people: 120, newSaves: 8, newReviews: 3, ...over,
});
const fullBatch = (over = {}) => EXPECTED_ROUTES.map(([store, platform], i) =>
  rec(store, platform, {people: 100 + i, newSaves: 10 + i, newReviews: 2 + i, ...over}));
const run = (data, opts = {}) => audit.auditEvidence(data, {now: NOW, ...opts});
const one = (over = {}, extra = {}) => run({day: DAY, records: [rec("苏杭汇", "抖音来客", over)]}, extra);
const codesAt = (result, index = 0) => result.rejected.find(r => r.index === index)?.codes ?? [];
const cli = (args, input) => spawnSync(process.execPath, [SCRIPT, ...args], {
  input: input === undefined ? undefined : (typeof input === "string" ? input : JSON.stringify(input)),
  encoding: "utf8",
});

test("固定分母：五品牌六店十渠道与 advisorRoutes 精确一致", () => {
  assert.deepEqual(audit.ROUTES.map(r => [r.store, r.platform]), EXPECTED_ROUTES);
  assert.equal(audit.ROUTES.length, 10);
  assert.equal(audit.BRANDS.length, 5);
  assert.equal(new Set(audit.ROUTES.map(r => audit.brandOf(r.store))).size, 5);
  assert.ok(audit.ROUTES.some(r => r.store === "PARTYKING星悦里" && r.platform === "抖音来客"));
  assert.ok(audit.ROUTES.some(r => r.store === "PARTYKING钜潮荟" && r.platform === "抖音来客"));
  assert.ok(!audit.ROUTES.some(r => r.store.startsWith("PARTYKING") && r.platform === "美团经营宝"));
});

test("身份等级：bot-confirmed/feishu-original 入账，代答仅参考，未知拒收", () => {
  assert.equal(audit.ledgerGrade("bot-confirmed"), "ledger");
  assert.equal(audit.ledgerGrade("feishu-original"), "ledger");
  assert.equal(audit.ledgerGrade("api-reply"), "reference");
  assert.equal(audit.ledgerGrade("web-relay"), "reference");
  assert.equal(audit.ledgerGrade("unknown"), "rejected");
  assert.equal(audit.ledgerGrade(""), "rejected");
});

test("正例：十渠道完整证据全部通过，三项非财务指标含 0 与数字字符串均可", () => {
  const batch = fullBatch();
  batch[0] = {...batch[0], kind: "feishu-original", sourceKind: "feishu-original", accountId: undefined};
  batch[1] = {...batch[1], people: "0", newSaves: "7", newReviews: 0};
  const result = run({day: DAY, records: batch});
  assert.equal(result.ok, true);
  assert.deepEqual(result.rejected, []);
  assert.equal(result.counts.accepted, 10);
  assert.equal(result.coverage.expected, 10);
  assert.equal(result.coverage.covered, 10);
  assert.deepEqual(result.coverage.missing, []);
  assert.ok(result.channels.every(c => c.status === "ok" && c.metrics && c.evidenceRef));
  const su = result.channels.find(c => c.store === "苏杭汇" && c.platform === "美团经营宝");
  assert.deepEqual(su.metrics, {people: 0, newSaves: 7, newReviews: 0});
});

test("正例：同证据去重、同观察双证据去重、旧取数被新取数替代且不重复计数", () => {
  const batch = fullBatch();
  const withReceipt = {...batch[0], receiptId: "r-1"};
  // 同回执同证据重复一次：三条同观察副本只保留一条，去重两条（保留原件 + 一条回执副本）
  const result = run({day: DAY, records: [...batch, withReceipt, {...withReceipt}]});
  assert.equal(result.ok, true);
  assert.equal(result.counts.accepted, 10);
  assert.equal(result.counts.deduped, 2);
  assert.equal(result.counts.rejected, 0);

  // 同渠道同日不同取数时间：新值胜出，旧记录归档为 superseded
  const corrected = rec("苏杭汇", "抖音来客", {
    evidenceRef: "ev-苏杭汇-抖音来客-v2",
    captured: "2026-12-20T09:45+08:00", at: Date.parse("2026-12-20T09:45+08:00"),
    people: 999, newSaves: 88, newReviews: 77,
  });
  const fixed = run({day: DAY, records: [...batch, corrected]});
  assert.equal(fixed.ok, true);
  assert.equal(fixed.counts.accepted, 10);
  assert.equal(fixed.counts.superseded, 1);
  const win = fixed.accepted.find(r => r.store === "苏杭汇" && r.platform === "抖音来客");
  assert.equal(win.people, 999);
  assert.equal(win.evidenceRef, "ev-苏杭汇-抖音来客-v2");

  // 同渠道同日同指标同时间、不同 evidenceRef：同观察去重
  const dual = run({records: [rec("苏杭汇", "抖音来客"), rec("苏杭汇", "抖音来客", {evidenceRef: "ev-second"})]});
  assert.equal(dual.ok, true);
  assert.equal(dual.counts.accepted, 1);
  assert.equal(dual.counts.deduped, 1);
  assert.equal(dual.counts.rejected, 0);
});

test("正例：CLI 从 stdin 读取并返回 0；脚本可执行且带 shebang", () => {
  const mode = statSync(SCRIPT).mode;
  assert.ok((mode & 0o111) !== 0, "脚本必须可执行");
  assert.match(readFileSync(SCRIPT, "utf8").split("\n")[0], /^#!\/usr\/bin\/env node/);
  const res = cli(["--day", DAY, "--now", String(NOW)], {records: fullBatch()});
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.counts.accepted, 10);
  assert.equal(out.coverage.covered, 10);
});

test("反例：错店/错渠道/商户不符/观测门店不符一律拒绝", () => {
  const wrongStore = run({day: DAY, records: [...fullBatch(), rec("不存在门店", "抖音来客")]});
  assert.equal(wrongStore.ok, false);
  assert.ok(codesAt(wrongStore, 10).includes("wrong-store"));

  const brandOnly = one({store: "PARTYKING"});
  assert.equal(brandOnly.ok, false);
  assert.ok(codesAt(brandOnly).includes("wrong-store"));

  const wrongPair = one({store: "PARTYKING星悦里", platform: "美团经营宝"});
  assert.equal(wrongPair.ok, false);
  assert.ok(codesAt(wrongPair).includes("invalid-channel"));

  const badPlatform = one({platform: "小红书"});
  assert.equal(badPlatform.ok, false);
  assert.ok(one({platform: "小红书"}).rejected[0].codes.some(c => c === "invalid-channel" || c === "wrong-store"));

  const merchantMismatch = one({store: "江南公社", merchant: "苏杭汇(昆山首创奥特莱斯店)"});
  assert.equal(merchantMismatch.ok, false);
  assert.ok(codesAt(merchantMismatch).includes("wrong-store"));

  const merchantOk = one({store: "江南公社", merchant: "江南公社(测试店)"});
  assert.equal(merchantOk.rejected.length, 0);

  const observedMismatch = one({store: "江南公社", observedStore: "苏杭汇"});
  assert.equal(observedMismatch.ok, false);
  assert.ok(codesAt(observedMismatch).includes("wrong-store"));

  const channelMismatch = one({platform: "抖音来客", channel: "美团经营宝"});
  assert.equal(channelMismatch.ok, false);
  assert.ok(codesAt(channelMismatch).includes("channel-mismatch"));
});

test("反例：来源身份与来源类别不合规全部拒绝", () => {
  const cases = [
    [{kind: "api-reply"}, "reference-only"],
    [{kind: "web-relay"}, "reference-only"],
    [{kind: "unknown"}, "unknown-source"],
    [{kind: undefined}, "missing-source"],
    [{kind: "made-up"}, "unknown-source"],
    [{kind: "bot-confirmed", accountId: ""}, "identity-incomplete"],
    [{sourceKind: "simulated"}, "non-counted-source"],
    [{sourceKind: "ledger"}, "non-counted-source"],
    [{sourceKind: "selfcheck"}, "non-counted-source"],
    [{sourceKind: "customer-display"}, "non-counted-source"],
    [{rehearsal: true}, "simulated-source"],
    [{selfCheck: true}, "selfcheck-source"],
    [{kind: "feishu-original", sourceKind: "collection"}, "source-conflict"],
    [{kind: "bot-confirmed", sourceKind: "feishu-original"}, "source-conflict"],
    [{status: "failed"}, "record-terminal-bad"],
  ];
  for (const [over, expected] of cases) {
    const result = one(over);
    assert.equal(result.ok, false, `应拒绝 ${JSON.stringify(over)}`);
    assert.ok(codesAt(result).includes(expected), `${JSON.stringify(over)} 应含 ${expected}，实际 ${codesAt(result)}`);
  }
});

test("反例：日期/时间/有效性异常全部拒绝（北京时间与跨日串单）", () => {
  const cases = [
    [{day: "2026-02-30"}, "invalid-day"],
    [{day: undefined}, "missing-day"],
    [{day: "2026-12-18"}, "wrong-day"],
    [{captured: undefined, at: undefined}, "missing-time"],
    [{captured: "2026-12-20T09:30:00Z"}, "invalid-time"],
    [{captured: "2026-12-20T09:30+08:00", at: AT + 180000}, "time-mismatch"],
    [{captured: "2026-12-20T10:30+08:00", at: Date.parse("2026-12-20T10:30+08:00")}, "capture-in-future"],
    [{captured: "2026-12-19T23:00+08:00", at: Date.parse("2026-12-19T23:00+08:00")}, "same-day-incomplete"],
    [{day: "2026-12-18"}, "stale-capture"],
    [{expiresAt: NOW - 1000}, "signal-expired"],
    [{expiresAt: "soon"}, "invalid-validity"],
    [{notBefore: NOW + 3600000}, "not-yet-valid"],
  ];
  for (const [over, expected] of cases) {
    const result = one(over);
    assert.equal(result.ok, false, `应拒绝 ${JSON.stringify(over)}`);
    assert.ok(codesAt(result).includes(expected), `${JSON.stringify(over)} 应含 ${expected}，实际 ${codesAt(result)}`);
  }
  // 业务日晚于取数日：不指定审计日单独验证跨日串单拒绝
  const futureBiz = run({records: [rec("苏杭汇", "抖音来客", {day: "2026-12-21"})]});
  assert.equal(futureBiz.ok, false);
  assert.ok(codesAt(futureBiz).includes("business-day-future"));
});

test("反例：三项非财务指标缺失/非法/混入财务字段全部拒绝", () => {
  for (const key of ["people", "newSaves", "newReviews"]) {
    for (const bad of [undefined, null, "", "abc", -1, 1.5, "1.5", "1e3", 1000000000000, true]) {
      const result = one({[key]: bad});
      assert.equal(result.ok, false, `${key}=${JSON.stringify(bad)} 应拒绝`);
      const codes = codesAt(result);
      assert.ok(
        codes.includes(`missing-metric:${key}`) || codes.includes(`invalid-metric:${key}`),
        `${key}=${JSON.stringify(bad)} 应命中缺少/非法指标，实际 ${codes}`,
      );
    }
  }
  const fin = one({revenue: 12345});
  assert.equal(fin.ok, false);
  assert.ok(codesAt(fin).includes("financial-metric-forbidden"));
  const finCn = one({营业额: 1});
  assert.equal(finCn.ok, false);
  assert.ok(codesAt(finCn).includes("financial-metric-forbidden"));
});

test("反例：缺证据必须失败（单条缺 evidenceRef、空批次、CLI 非零退出）", () => {
  for (const bad of [undefined, "", "   ", null]) {
    const result = one({evidenceRef: bad});
    assert.equal(result.ok, false, `evidenceRef=${JSON.stringify(bad)} 必须失败`);
    assert.ok(codesAt(result).includes("missing-evidence"), `实际 ${codesAt(result)}`);
  }
  const empty = run({day: DAY, records: []});
  assert.equal(empty.ok, false);
  assert.equal(empty.counts.accepted, 0);
  assert.equal(empty.coverage.covered, 0);
  assert.equal(empty.coverage.missing.length, 10);
  assert.ok(empty.gaps.some(g => g.code === "missing-evidence"));
  assert.ok(empty.gaps.some(g => g.code === "missing-channel"));

  const cliMissing = cli(["--day", DAY, "--now", String(NOW)], {records: [rec("苏杭汇", "抖音来客", {evidenceRef: ""})]});
  assert.equal(cliMissing.status, 1, "缺证据 CLI 必须非零退出");
  const out = JSON.parse(cliMissing.stdout);
  assert.equal(out.ok, false);
  assert.ok(out.rejected[0].codes.includes("missing-evidence"));
});

test("反例：重复冲突（回执冲突/证据复用/同刻不同值）与缺口渠道必须失败", () => {
  const receiptConflict = run({records: [
    rec("苏杭汇", "抖音来客", {receiptId: "same-r", people: 1}),
    rec("苏杭汇", "抖音来客", {receiptId: "same-r", people: 2, evidenceRef: "ev-other"}),
  ]});
  assert.equal(receiptConflict.ok, false);
  assert.ok(receiptConflict.rejected.every(r => r.codes.includes("receipt-conflict")));

  const reuseBatch = fullBatch();
  reuseBatch[1] = {...reuseBatch[0], store: "苏杭汇", platform: "美团经营宝", people: 1};
  const reuse = run({day: DAY, records: reuseBatch});
  assert.equal(reuse.ok, false);
  assert.ok(reuse.rejected.some(r => r.codes.includes("evidence-reuse")));
  assert.ok(reuse.coverage.missing.includes("苏杭汇/美团经营宝"));

  const conflict = run({records: [
    rec("苏杭汇", "抖音来客", {people: 10, evidenceRef: "ev-a"}),
    rec("苏杭汇", "抖音来客", {people: 20, evidenceRef: "ev-b"}),
  ]}, {day: DAY});
  assert.equal(conflict.ok, false);
  assert.ok(conflict.rejected.some(r => r.codes.includes("conflict")));
  assert.equal(conflict.counts.accepted, 0);

  const partial = fullBatch().slice(0, 9);
  const missed = run({day: DAY, records: partial});
  assert.equal(missed.ok, false);
  assert.deepEqual(missed.coverage.missing, ["PARTYKING钜潮荟/抖音来客"]);
  assert.equal(missed.counts.rejected, 0);
  assert.ok(missed.channels.find(c => c.store === "PARTYKING钜潮荟").status === "missing");
  assert.ok(missed.gaps.some(g => g.code === "missing-channel"));

  const cliPartial = cli(["--day", DAY, "--now", String(NOW)], {records: partial});
  assert.equal(cliPartial.status, 1);
  assert.equal(JSON.parse(cliPartial.stdout).ok, false);
});

test("CLI 错误路径：非法 JSON、未知参数、缺失文件返回 2；--help 返回 0", () => {
  assert.equal(cli([], "{bad json").status, 2);
  assert.equal(cli(["--unknown"], fullBatch()).status, 2);
  assert.equal(cli(["/tmp/h50-w01-does-not-exist.json"]).status, 2);
  const help = cli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /五店十渠道/);
});
