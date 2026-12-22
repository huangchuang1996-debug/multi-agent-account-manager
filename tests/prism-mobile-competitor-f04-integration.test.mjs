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
    plugins: [{
      name: "offline-tauri",
      setup(build) {
        build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "offline", namespace: "fake" }));
        build.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
          contents: "export const invoke=(...args)=>globalThis.mockDevice?globalThis.mockDevice(...args):Promise.reject(new Error(\"offline tauri invoke\"));",
        }));
      },
    }],
  });
  return import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
};
const biz = await load("./src/prism-business");
const data = await load("./src/prism-business-data");
const comp = await load("./src/prism-mobile-competitor");
const recovery = await load("./src/prism-recovery");

test("F04 端到端：样本包导入、本机恢复、03复核和 01/04 选题交接", async () => {
const NOW = Date.parse("2026-12-22T10:00:00+08:00");
const scope = { businessDistrict: "昆山城西", category: "江浙菜", benchmark: "标杆甲", branchId: "branch-a" };
const evidenceRefs = ["shot-detail-1", "shot-time-1"];
const sample = (platform, over = {}) => ({
  platform,
  ...scope,
  surface: "expanded-branch",
  collapsedBranch: false,
  listDetail: { consistent: true, listEvidenceRef: "shot-list-1", detailEvidenceRef: "shot-detail-1" },
  ranking: ["点评", "美团"].includes(platform) ? { region: "昆山", listName: "江浙菜热门榜", rank: 3, surface: "expanded-branch" } : null,
  metrics: {
    heat: platform === "点评" ? 1200 : null,
    starRating: platform === "美团" ? 4.6 : null,
    collections: platform === "点评" ? 88 : null,
    checkIns: platform === "美团" ? 31 : null,
    reviews: platform === "点评" ? 52 : null,
    packagePrice: platform === "美团" ? 128 : null,
    interactions: { likes: platform === "抖音" ? 20 : null, collections: platform === "小红书" ? 9 : null, comments: null, shares: null },
  },
  adMarked: null,
  work: ["抖音", "小红书"].includes(platform) ? { id: platform === "抖音" ? "dy-work-1" : "xhs-work-1", format: "图文", title: "公开标题", publishedAt: NOW - 86400000 } : null,
  capturedAt: NOW - 45000,
  sourceLabel: "05真机公开页",
  observedAt: NOW - 46000,
  evidenceRef: "shot-detail-1",
  timeEvidenceRef: "shot-time-1",
  ...over,
});
const bundle = {
  schema: "huawei-competitor-mobile-v1",
  exportedAt: NOW - 30000,
  collectorSeat: "05",
  device: { deviceId: "phone-hash-05", serial: "SER-MATE50", model: "HUAWEI Mate 50 RS", holder: "05", operatorSeat: "05", accessPath: "direct-usb", claimedAt: NOW - 60000, userRevoked: false, screenOffRequested: false },
  scope,
  session: {
    boot: { deviceSerial: "SER-MATE50", model: "HUAWEI Mate 50 RS", seat: "05", operatorSeat: "05", accessPath: "direct-usb", at: NOW - 59000 },
    attach: { deviceSerial: "SER-MATE50", operatorSeat: "05", accessPath: "direct-usb", at: NOW - 58000, controlChannel: "local-readonly" },
    events: [
      { type: "act", actionId: "a1", action: "open-public-list", frameVersion: 1, currentFrameVersion: 1, pageKind: "public", pageId: "list", connected: true, at: NOW - 57000 },
      { type: "act", actionId: "a2", action: "capture-list", frameVersion: 2, currentFrameVersion: 2, pageKind: "public", pageId: "list", connected: true, at: NOW - 56000 },
      { type: "receipt", at: NOW - 55500, evidenceRef: "shot-list-1" },
      { type: "act", actionId: "a3", action: "open-public-detail", frameVersion: 3, currentFrameVersion: 3, pageKind: "public", pageId: "detail", connected: true, at: NOW - 55000 },
      { type: "act", actionId: "a4", action: "capture-detail", frameVersion: 4, currentFrameVersion: 4, pageKind: "public", pageId: "detail", connected: true, at: NOW - 54000 },
      { type: "receipt", at: NOW - 53500, evidenceRef: "shot-detail-1" },
      { type: "act", actionId: "a5", action: "capture-time", frameVersion: 5, currentFrameVersion: 5, pageKind: "public", pageId: "detail", connected: true, at: NOW - 53000 },
      { type: "receipt", at: NOW - 52500, evidenceRef: "shot-time-1" },
    ],
    terminal: { at: NOW - 40000, reason: "released" },
  },
  samples: [sample("点评"), sample("美团"), sample("抖音"), sample("小红书")],
};
const text = JSON.stringify(bundle);
assert.equal(comp.parseCompetitorBundle(text, NOW).status, "accepted");

const memory = new Map();
globalThis.localStorage = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => memory.set(key, value),
  removeItem: (key) => memory.delete(key),
};
const state = { localDeviceId: crypto.randomUUID(), settings: { teamModeEnabled: false }, accounts: [], groupChats: [], workOrders: [] };
data.saveLedger(state, data.ledgerKey(state), data.blankLedger());
const notices = [];
const forms = [];
const root = {
  isConnected: true,
  dataset: { bizRev: String(data.readLedger(state).revision), bizTab: "topics" },
  querySelector: () => null,
  querySelectorAll: (selector) => selector === "form[data-biz-form]" ? forms : [],
};
globalThis.document = { querySelector: (selector) => selector === "[data-biz-rev]" ? root : null };
globalThis.FormData = class {
  constructor(el) {
    this.entriesMap = new Map(Object.entries(el.values || {}));
  }
  [Symbol.iterator]() { return this.entriesMap[Symbol.iterator](); }
};
const makeForm = (name, values = {}, file = null) => {
  const el = {
    dataset: { bizForm: name },
    values,
    elements: { namedItem: () => null },
    closest: () => null,
    querySelector: (selector) => selector === 'input[type="file"]' && file ? { files: [file] } : null,
  };
  forms.push(el);
  return el;
};
const importForm = makeForm("mobileCompetitor", {}, { size: text.length, text: async () => text });
const confirmForm = makeForm("confirmMobileCompetitor", { confirmed: "on" });
const review = {
  id: "review-f04-1",
  reviewerSeat: "03",
  verdict: "pass",
  reviewedAt: NOW - 20000,
  scope,
  evidenceRefs,
  sameStoreEvidenceRef: "shot-detail-1",
  note: "03同店复核通过",
};
const reviewForm = makeForm("reviewCompetitor", { review: JSON.stringify(review) });
const parsedProbe = comp.parseCompetitorBundle(text, NOW);
if (parsedProbe.status !== "accepted") throw Error("probe parse rejected");
const admittedProbe = comp.admitCompetitorSamples([], parsedProbe.import.samples);
const probeLedger = { revision: 1, metrics: [], assets: [], plans: [], competitorSamples: admittedProbe.rows };
assert.equal(recovery.validRecord(data.ledgerKey(state), JSON.stringify(probeLedger)), true);
biz.bindBusiness({
  getState: () => state,
  rerender() {},
  notice: (message) => notices.push(message),
  invoke() { throw new Error("offline test must not invoke"); },
});
const submit = async (el) => {
  await el.onsubmit({ preventDefault() {} });
  root.dataset.bizRev = String(data.readLedger(state).revision);
};
await submit(importForm);
assert.match(notices.at(-1), /设备链|校验/);
await submit(confirmForm);
assert.equal(data.readLedger(state).competitorSamples.length, 4);
await submit(reviewForm);
assert.equal(data.readLedger(state).competitorReviews.length, 1);
const html = biz.renderBusiness(state, "topics");
assert.match(html, /05 华为真机四平台竞品/);
assert.match(html, /03已复核 · 可供01\/04/);
assert.match(html, /data-competitor-think="0"/);
assert.match(html, /缺值留空/);
});
