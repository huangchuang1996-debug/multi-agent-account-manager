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
  for (let i = 0; i < 5; i += 1) await new Promise((done) => setImmediate(done));
};
const status = (phones = null, notice = "") => ({
  platform: "windows",
  iphone: false,
  grok: false,
  binaries: ["adb", "scrcpy"],
  templatePaths: {},
  phones,
  notice,
  hostName: "084",
});

function dom() {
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
  return { events, nodes, container, root };
}
const clickButton = (dataset = {}) => ({ disabled: false, hasAttribute: () => false, dataset });

test("H04 设备台真实调用链：观测领取后启动；观测失败立即撤画面停控", async () => {
  const mate = { id: "a".repeat(64), model: "HUAWEI Mate 50 RS", state: "ready" };
  const calls = [];
  let holder = null;
  let failObserve = false;
  const realDateNow = Date.now;
  let clock = realDateNow();
  Date.now = () => clock;
  const systemObservation = () => ({
    deviceId: mate.id,
    connected: true,
    locked: false,
    displayOn: false,
    foregroundPackage: "com.dianping.v1",
    foregroundKind: "public-business",
    observedAtMs: Date.now(),
  });
  const projectionView = () => ({
    role: "084-controller",
    deviceId: mate.id,
    running: true,
    panelOffMethod: "scrcpy-turn-screen-off",
    startedAtMs: Date.now(),
    controlRunning: true,
    // C24-G06 整合跟进:G01 新约——只看端运行态本机不可证,布尔即伪造;
    // 夹具建模新现实 null=未知(严格闸由 c24-g01 套件独立验证,非削弱)
    viewOnlyRunning: null,
    viewerControl: false,
  });
  globalThis.mockDevice = async (cmd, args) => {
    assert.equal(cmd, "prism_devices");
    calls.push([args.action, args.device, args.task]);
    if (args.action === "status") return status(null, "");
    if (args.action === "scan") return status([mate], "检测完成");
    if (args.action === "g07-observe") {
      if (failObserve) throw "系统观测中断";
      return { ...status([mate], "系统观测已读取"), phoneObservation: systemObservation(), g07Projection: projectionView() };
    }
    if (args.action === "claim") {
      if (holder && holder !== args.task) throw "双人争用仅一人得权";
      holder = args.task;
      return status(null, "已领取设备");
    }
    if (args.action === "mirror") {
      return { ...status([mate], "G07 投映已启动"), phoneObservation: systemObservation(), g07Projection: projectionView() };
    }
    if (args.action === "g07-stop-projection") {
      return { ...status([mate], "已收起本任务投映"), g07Projection: null, phoneObservation: systemObservation() };
    }
    return status(null, "");
  };

  const intervals = [];
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  globalThis.setInterval = (fn, ms) => {
    const id = { fn, ms, active: true };
    intervals.push(id);
    return id;
  };
  globalThis.clearInterval = (id) => {
    const row = intervals.find((item) => item === id);
    if (row) row.active = false;
  };

  try {
    const { events, nodes, root } = dom();
    const node = (sel) => {
      if (!nodes.has(sel)) nodes.set(sel, {});
      return nodes.get(sel);
    };
    devices.renderDevices(root, { settings: { teamModeEnabled: false, mcpServers: [] }, accounts: [], toolRegistry: [] });
    await tick();
    const click = (button) => events.click({ target: { closest: () => button } });
    click({ ...clickButton(), hasAttribute: (name) => name === "data-scan" });
    await tick();
    click(clickButton({ claim05: mate.id }));
    await tick();
    assert.equal(calls.some((row) => row[0] === "claim"), false, "未确认 05 本人直连时不得领取");
    assert.match(nodes.get("output").textContent, /USB relay|他人操作|自主/);
    nodes.get("[data-direct05]").checked = true;
    click(clickButton({ claim05: mate.id }));
    await tick();
    assert.deepEqual(calls.filter((row) => row[0] === "claim").at(-1), ["claim", mate.id, "05"]);

    events.input({ target: { matches: (sel) => sel === "[data-g07-task]", value: "task-live" } });
    events.input({ target: { matches: (sel) => sel === "[data-owner-unlocked05]", checked: true } });
    const now = Date.now();
    const envelope = {
      schema: "prism-h04-system-observation-v1",
      g01: {
        stop: false,
        f04Handover: { ready: true },
        screen: { locked: false, screenOff: true },
        foreground: { kind: "public", packageId: "com.dianping.v1" },
        devices: [{ idHash: "g01-hash", state: "device" }],
      },
      projection: {
        schema: "prism-h04-dual-projection-observation-v1",
        taskId: "task-live",
        deviceId: mate.id,
        g01DeviceIdHash: "g01-hash",
        controllerHost: "084",
        viewerHost: "Lenovo",
        phoneHost: "084",
        phoneHosts: ["084"],
        dualChannel: "authorized-intranet",
        singleController: true,
        viewerControl: false,
        panelOffMethod: "scrcpy-turn-screen-off",
        identityKnown: true,
        ownerUnlockedAttested: true,
        ownerAttestation: { seat: "05", method: "explicit-operator", at: now - 100 },
        controllerFrame: { host: "084", taskId: "task-live", frameVersion: 9, at: now - 80, fake: false },
        viewerFrame: { host: "Lenovo", taskId: "task-live", frameVersion: 9, at: now - 90, fake: false },
      },
    };
    node("[data-g07-observation-input]").value = JSON.stringify(envelope);
    click(clickButton({ g07Load: "" }));
    await tick();
    assert.match(nodes.get("output").textContent, /授权系统观测已纳入/);

    click(clickButton({ g07Start: mate.id }));
    await tick();
    assert.deepEqual(calls.at(-1), ["mirror", mate.id, "05"], `output=${nodes.get("output").textContent}; g07=${nodes.get("[data-g07-status]")?.textContent}`);
    assert.match(nodes.get("output").textContent, /G07 单控黑屏投映已启动；只看端保持未知/);

    clock += 21_000;
    envelope.projection.ownerAttestation.at = clock - 100;
    envelope.projection.controllerFrame = { host: "084", taskId: "task-live", frameVersion: 10, at: clock - 80, fake: false };
    envelope.projection.viewerFrame = { host: "Lenovo", taskId: "task-live", frameVersion: 10, at: clock - 90, fake: false };
    node("[data-g07-observation-input]").value = JSON.stringify(envelope);
    click(clickButton({ g07Load: "" }));
    await tick();
    click(clickButton({ g07Observe: mate.id }));
    await tick();
    assert.equal(calls.filter((row) => row[0] === "claim").length, 2, "采集有效且观测连续时应通过真实后端链续期 05 领取");

    failObserve = true;
    click(clickButton({ g07Observe: mate.id }));
    await tick();
    const lastObserve = calls.map((row) => row[0]).lastIndexOf("g07-observe");
    const stopAfter = calls.findIndex((row, index) => index > lastObserve && row[0] === "g07-stop-projection");
    assert.notEqual(stopAfter, -1, "系统观测中断后必须先撤画面停控");
    assert.match(nodes.get("output").textContent, /系统观测失败，已撤画面停控/);
  } finally {
    Date.now = realDateNow;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  }
});
