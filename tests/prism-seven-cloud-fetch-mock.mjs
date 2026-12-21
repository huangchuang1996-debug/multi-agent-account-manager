// Offline fetch mock for QA05 CLI tests. Never opens a real network socket.
const scenario = process.env.PRISM_QA05_FETCH ?? "ok";
const now = Number(process.env.PRISM_QA05_NOW ?? "1766300000000");
const digest = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const vms = {};
for (const id of ["01", "02", "03", "04", "05", "10", "11"]) {
  vms[id] = {
    hostId: id,
    version: "pkg-e04-2",
    appId: "prism-cloud-agent",
    appRunning: true,
    processRunning: true,
    processId: `pid-${id}`,
    sha256: digest,
    egress: id === "10" || id === "11" ? "vultr" : "five-store",
    managementReachable: true,
  };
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
    return jsonResponse(200, {version: "pkg-e04-2", sha256: digest});
  }
  const hostId = hostIdFrom(href);
  const vm = vms[hostId];
  if (!vm) return jsonResponse(404, {error: "missing"});
  if (href.endsWith("/v1/identity")) {
    return jsonResponse(200, {hostId, alias: `cloud-${hostId}`, interface: "prism-mgmt-v1"});
  }
  if (href.endsWith("/v1/backup")) {
    return jsonResponse(200, {...vm});
  }
  if (href.endsWith("/v1/stage-install")) {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    vm.version = body.version;
    vm.appId = body.appId;
    vm.sha256 = body.sha256;
    return jsonResponse(200, {staged: true, version: vm.version, sha256: vm.sha256});
  }
  if (href.endsWith("/v1/version")) {
    return jsonResponse(200, {
      version: vm.version,
      processRunning: true,
      processId: vm.processId,
      sha256: vm.sha256,
    });
  }
  if (href.endsWith("/v1/egress")) {
    return jsonResponse(200, {
      appId: vm.appId,
      processRunning: true,
      egress: vm.egress,
      evidenceId: `ev-${hostId}`,
      observedAt: now,
      usedDirect: vm.egress === "direct",
    });
  }
  if (href.endsWith("/v1/restore")) {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    Object.assign(vm, body);
    return jsonResponse(200, {restored: true});
  }
  return jsonResponse(500, {error: "unexpected"});
};
