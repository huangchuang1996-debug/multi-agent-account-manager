import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const load = async (entry) => {
  const bundle = await build({
    stdin: { contents: `export * from "${entry}";`, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  return import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
};
const panel = await load("./src/prism-competitor-panel");
const recovery = await load("./src/prism-recovery");

const scope = { businessDistrict: "昆山城西", category: "江浙菜", benchmark: "标杆甲", branchId: "branch-a" };
const interactions = { likes: null, collections: null, comments: null, shares: null };
const sample = {
  platform: "点评",
  operatorSeat: "05",
  accessPath: "direct-usb",
  ...scope,
  surface: "detail",
  collapsedBranch: false,
  listDetail: { consistent: null, listEvidenceRef: "", detailEvidenceRef: "" },
  ranking: null,
  metrics: {
    heat: null,
    starRating: null,
    collections: null,
    checkIns: null,
    reviews: null,
    packagePrice: null,
    interactions,
  },
  adMarked: null,
  work: null,
  candidate: false,
  capturedAt: 1_797_904_755_000,
  sourceLabel: "05真机公开页",
  observedAt: 1_797_904_754_000,
  evidenceRef: "shot-detail-1",
  timeEvidenceRef: "shot-time-1",
};
const review = {
  id: "review-f04-panel",
  reviewerSeat: "03",
  verdict: "pass",
  reviewedAt: 1_797_904_780_000,
  scope,
  evidenceRefs: ["shot-detail-1", "shot-time-1"],
  sameStoreEvidenceRef: "shot-detail-1",
  note: "03同店复核通过",
};
const ledger = {
  revision: 1,
  metrics: [],
  assets: [],
  plans: [],
  competitorSamples: [sample],
  competitorReviews: [review],
};
const key = "prism:business:v1:" + JSON.stringify(["local-device", "single"]);

test("F04 本机恢复 schema： competitor 样本/复核可回读，缺值留空且远程证据与篡改被拒", () => {
  assert.equal(recovery.validRecord(key, JSON.stringify(ledger)), true);
  const remote = structuredClone(ledger);
  remote.competitorSamples[0].evidenceRef = "https://example.invalid/shot.png";
  assert.equal(recovery.validRecord(key, JSON.stringify(remote)), false);
  const zeroRank = structuredClone(ledger);
  zeroRank.competitorSamples[0].ranking = { region: "昆山", listName: "江浙菜热门榜", rank: 0, surface: "detail" };
  assert.equal(recovery.validRecord(key, JSON.stringify(zeroRank)), false);
  const extra = structuredClone(ledger);
  extra.competitorSamples[0].accountCookie = "secret";
  assert.equal(recovery.validRecord(key, JSON.stringify(extra)), false);
  const wrongSeat = structuredClone(ledger);
  wrongSeat.competitorReviews[0].reviewerSeat = "05";
  assert.equal(recovery.validRecord(key, JSON.stringify(wrongSeat)), false);
  const relay = structuredClone(ledger);
  relay.competitorSamples[0].operatorSeat = "local-operator";
  relay.competitorSamples[0].accessPath = "usb-relay";
  assert.equal(recovery.validRecord(key, JSON.stringify(relay)), false);
  const noNote = structuredClone(ledger);
  delete noNote.competitorReviews[0].note;
  assert.equal(recovery.validRecord(key, JSON.stringify(noNote)), true);
});

test("F04 竞品面板：03 复核后显示 01/04 交接，缺值不以零补齐，HTML 全转义", () => {
  const unsafeScope = { ...scope, benchmark: "标杆<script>alert(1)</script>" };
  const unsafe = {
    ...sample,
    ...unsafeScope,
    metrics: { ...sample.metrics, heat: null, interactions },
  };
  const unsafeReview = { ...review, scope: unsafeScope };
  const html = panel.renderMobileCompetitorPanel({ ...ledger, competitorSamples: [unsafe], competitorReviews: [unsafeReview] }, true, null);
  assert.match(html, /05 华为真机四平台竞品/);
  assert.match(html, /03已复核 · 可供01\/04/);
  assert.match(html, /data-competitor-think="0"/);
  assert.match(html, /带证据供 01\/04 选题/);
  assert.match(html, /列表详情核对留空/);
  assert.match(html, /热度 —/);
  assert.doesNotMatch(html, /热度 0/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
});

test("F04 竞品面板：只读身份和无复核样本不得显示交接入口", () => {
  const readonly = panel.renderMobileCompetitorPanel(ledger, false, null);
  assert.doesNotMatch(readonly, /data-competitor-think/);
  assert.doesNotMatch(readonly, /data-biz-form="mobileCompetitor"/);
  const pending = panel.renderMobileCompetitorPanel({ ...ledger, competitorReviews: [] }, true, null);
  assert.match(pending, /待03同店复核/);
  assert.doesNotMatch(pending, /data-competitor-think/);
});
