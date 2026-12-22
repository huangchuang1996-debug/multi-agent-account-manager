import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/prism-devices.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [{
    name: "offline-tauri",
    setup(build) {
      build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "offline", namespace: "fake" }));
      build.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
        contents: "export const invoke=(...args)=>globalThis.mockDevice(...args);",
      }));
    },
  }],
});
const devices = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const tick = async () => {
  await new Promise((done) => setImmediate(done));
  await new Promise((done) => setImmediate(done));
};
const status = (phones = null, notice = "") => ({
  platform: "macos",
  iphone: true,
  grok: false,
  binaries: ["adb", "scrcpy"],
  templatePaths: {},
  phones,
  notice,
});

test("F04 设备台：扫描后仅 Mate50 RS 显示 05 入口，领取/收回走后端独占链且保留设备行", async () => {
  const mate = { id: "a".repeat(64), model: "HUAWEI Mate 50 RS", state: "ready" };
  const other = { id: "b".repeat(64), model: "Pixel 8", state: "ready" };
  const calls = [];
  let holder = null;
  const observation = {
    deviceId: mate.id,
    connected: true,
    locked: false,
    displayOn: false,
    foregroundPackage: "com.dianping.v1",
    foregroundKind: "public-business",
    observedAtMs: Date.now(),
  };
  globalThis.mockDevice = async (cmd, args) => {
    assert.equal(cmd, "prism_devices");
    calls.push([args.action, args.device, args.task]);
    if (args.action === "status") return status(null, "");
    if (args.action === "scan") return status([mate, other], "检测完成");
    if (args.action === "g07-observe") return { ...status(null, "系统观测已读取"), phoneObservation: { ...observation, observedAtMs: Date.now() } };
    if (args.action === "claim") {
      if (holder && holder !== args.task) throw Error("双人争用仅一人得权");
      holder = args.task;
      return status(null, "已领取设备");
    }
    if (args.action === "release") {
      if (holder && holder !== args.task) throw Error("非持有人不能收回设备");
      holder = null;
      return status(null, "已收回设备");
    }
    return status(null, "");
  };

  const events = {};
  const nodes = new Map();
  const container = {
    setAttribute() {},
    removeAttribute() {},
    addEventListener(name, fn) { events[name] = fn; },
    querySelector(sel) {
      if (!nodes.has(sel)) nodes.set(sel, {});
      return nodes.get(sel);
    },
  };
  const root = {
    innerHTML: "",
    parentElement: { querySelector: () => null },
    querySelector: (sel) => sel === ".pr-devices" ? container : null,
  };
  const state = { settings: { teamModeEnabled: false, mcpServers: [] }, accounts: [], toolRegistry: [] };
  devices.renderDevices(root, state);
  await tick();
  assert.deepEqual(calls.map((row) => row[0]), ["status"]);

  const button = (attrs, dataset = {}) => ({
    disabled: false,
    hasAttribute: (name) => attrs.includes(name),
    dataset,
  });
  const click = (value) => events.click({ target: { closest: () => value } });
  click(button(["data-scan"]));
  await tick();
  assert.deepEqual(calls.map((row) => row[0]), ["status", "scan"]);
  const scanned = nodes.get("[data-phones]").innerHTML;
  assert.equal((scanned.match(/data-claim05/g) || []).length, 1, "只有华为 Mate50 RS 可出现 05 领取");
  assert.match(scanned, /05竞品真机/);
  assert.doesNotMatch(scanned, new RegExp(`data-claim05="${"b".repeat(64)}"`));

  click(button([], { claim05: mate.id }));
  await tick();
  assert.notDeepEqual(calls.at(-1), ["claim", mate.id, "05"], "未确认 05 本人直连时不得走后端领取");
  assert.match(nodes.get("output").textContent, /USB relay|他人操作|自主/);
  nodes.get("[data-direct05]").checked = true;
  observation.locked = true;
  click(button([], { claim05: mate.id }));
  await tick();
  assert.deepEqual(calls.at(-1), ["g07-observe", mate.id, "05"]);
  assert.equal(calls.some((row) => row[0] === "claim"), false, "锁屏或锁屏未知时不得进入后端领取");
  assert.match(nodes.get("output").textContent, /锁屏/);
  observation.locked = false;
  click(button([], { claim05: mate.id }));
  await tick();
  assert.deepEqual(calls.at(-1), ["claim", mate.id, "05"]);
  assert.equal(nodes.get("output").textContent, "已领取设备");
  assert.match(nodes.get("[data-phones]").innerHTML, /data-claim05/, "领取状态回读不得清空已扫描设备行");

  click(button([], { release05: mate.id }));
  await tick();
  assert.deepEqual(calls.at(-1), ["release", mate.id, "05"]);
  assert.equal(nodes.get("output").textContent, "已收回设备");
  assert.equal(holder, null);
});

test("F04 设备台：非 ready 的 Mate50 RS 只显示停用入口，点击不发起领取", async () => {
  const offlineMate = { id: "c".repeat(64), model: "HUAWEI Mate 50 RS", state: "offline" };
  const calls = [];
  globalThis.mockDevice = async (cmd, args) => {
    calls.push([args.action, args.device, args.task]);
    return args.action === "scan" ? status([offlineMate], "检测完成") : status(null, "");
  };
  const events = {};
  const nodes = new Map();
  const container = {
    setAttribute() {},
    removeAttribute() {},
    addEventListener(name, fn) { events[name] = fn; },
    querySelector(sel) {
      if (!nodes.has(sel)) nodes.set(sel, {});
      return nodes.get(sel);
    },
  };
  const root = { innerHTML: "", parentElement: { querySelector: () => null }, querySelector: () => container };
  devices.renderDevices(root, { settings: { teamModeEnabled: false, mcpServers: [] }, accounts: [], toolRegistry: [] });
  await tick();
  const scanButton = { disabled: false, hasAttribute: (name) => name === "data-scan", dataset: {} };
  events.click({ target: { closest: () => scanButton } });
  await tick();
  const html = nodes.get("[data-phones]").innerHTML;
  assert.match(html, new RegExp(`data-claim05="${"c".repeat(64)}" disabled`));
  const disabledClaim = { disabled: true, hasAttribute: () => false, dataset: { claim05: offlineMate.id } };
  events.click({ target: { closest: () => disabledClaim } });
  await tick();
  assert.deepEqual(calls.map((row) => row[0]), ["status", "scan"]);
});
