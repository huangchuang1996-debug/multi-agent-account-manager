import {appendFileSync, mkdirSync} from "node:fs";
import {dirname} from "node:path";
// Offline fetch mock for QA05 CLI tests. Never opens a real network socket.
const scenario = process.env.PRISM_QA05_FETCH ?? "ok";
const digest = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const startOld = scenario === "apply" || scenario === "delay-install" || scenario === "stopped" || scenario === "fail-after-apply";
const mismatch = scenario === "mismatch";

const vms = {};
for (const id of ["01", "02", "03", "04", "05", "10", "11"]) {
  const stopped = scenario === "stopped";
  vms[id] = {
    hostId: id,
    version: startOld ? "pkg-e04-0" : "pkg-e04-2",
    appId: "prism-cloud-agent",
    appRunning: !stopped,
    processRunning: !stopped,
    processId: stopped ? "" : `pid-${id}`,
    sha256: startOld ? "0".repeat(64) : digest,
    egress: id === "10" || id === "11" ? "vultr" : "five-store",
    managementReachable: true,
  };
}


const tracePath = process.env.PRISM_QA05_TRACE;
function traceOperation(operation, url) {
  if (!tracePath) return;
  mkdirSync(dirname(tracePath), {recursive: true});
  appendFileSync(tracePath, `${JSON.stringify({operation, url: String(url), at: Date.now()})}\n`);
}

function jsonResponse(status, body, extra = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    redirected: Boolean(extra.redirected),
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

function hostIdFrom(url) {
  return String(url).split("/cloud-")[1]?.slice(0, 2);
}

globalThis.fetch = async (url, init = {}) => {
  if (scenario === "cancel") {
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  }
  if (scenario === "hang") {
    await new Promise((_, reject) => {
      const fail = () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      };
      if (init.signal?.aborted) fail();
      else init.signal?.addEventListener("abort", fail, {once: true});
    });
  }
  if (scenario === "redirect") {
    return jsonResponse(302, {location: "https://elsewhere.example.invalid"}, {redirected: true});
  }
  if (scenario === "bad-status") {
    return jsonResponse(503, {error: "unavailable"});
  }
  if (init.redirect !== "error") {
    throw new Error("mock fetch 要求 redirect=error");
  }

  const href = String(url);
  if (href === "https://artifacts.example.invalid/prism-cloud-agent") {
    traceOperation("artifact-manifest", href);
    return jsonResponse(200, {version: "pkg-e04-2", sha256: digest});
  }
  const hostId = hostIdFrom(href);
  const vm = vms[hostId];
  if (!vm) return jsonResponse(404, {error: "missing"});
  if (href.endsWith("/v1/identity")) {
    return jsonResponse(200, {hostId, alias: `cloud-${hostId}`, interface: "prism-mgmt-v1"});
  }
  if (href.endsWith("/v1/backup")) {
    traceOperation("backup", href);
    return jsonResponse(200, {...vm});
  }
  if (href.endsWith("/v1/stage-install")) {
    traceOperation("stage-install", href);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (scenario === "delay-install") {
      await new Promise(resolve => setTimeout(resolve, 8_000));
    }
    vm.version = body.version;
    vm.appId = body.appId;
    vm.sha256 = body.sha256;
    vm.appRunning = true;
    vm.processRunning = true;
    vm.processId = `pid-${hostId}`;
    if (scenario === "fail-after-apply" && hostId === "02") {
      return jsonResponse(500, {error: "install interrupted"});
    }
    return jsonResponse(200, {staged: true, version: vm.version, sha256: vm.sha256});
  }
  if (href.endsWith("/v1/version")) {
    return jsonResponse(200, {
      version: vm.version,
      processRunning: mismatch ? false : vm.processRunning,
      processId: mismatch ? "" : vm.processId,
      sha256: vm.sha256,
    });
  }
  if (href.endsWith("/v1/egress")) {
    if (scenario === "delay-probe" && hostId === "01") {
      await new Promise(resolve => setTimeout(resolve, 6_000));
    }
    const observedAt = scenario === "stale"
      ? Date.now() - 6 * 60_000
      : (process.env.PRISM_QA05_NOW && process.env.PRISM_QA05_NOW !== "" ? Number(process.env.PRISM_QA05_NOW) : Date.now() - 1_000);
    return jsonResponse(200, {
      appId: vm.appId,
      processRunning: mismatch ? true : vm.processRunning,
      egress: vm.egress,
      evidenceId: `ev-${hostId}`,
      observedAt: scenario === "delay-probe" ? Date.now() : observedAt,
      usedDirect: vm.egress === "direct",
    });
  }
  if (href.endsWith("/v1/restore")) {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    Object.assign(vm, body);
    vm.processRunning = body.appRunning === true;
    vm.processId = vm.processRunning ? `pid-${hostId}` : "";
    return jsonResponse(200, {restored: true});
  }
  return jsonResponse(500, {error: "unexpected"});
};
