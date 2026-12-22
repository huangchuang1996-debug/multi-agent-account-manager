// Offline fake OpenSSH executable for CLI injection tests. It never opens a socket.
import {existsSync, readFileSync, writeFileSync} from "node:fs";

const statePath = process.env.PRISM_FAKE_SSH_STATE;
if (!statePath) {
  console.error("PRISM_FAKE_SSH_STATE is required");
  process.exit(87);
}

const ids = ["01", "02", "03", "04", "05", "10", "11"];
const targetSha = "a".repeat(64);
const oldSha = "0".repeat(64);

function initialState() {
  const hosts = {};
  for (const id of ids) {
    hosts[id] = {
      version: "pkg-e04-0",
      sha256: oldSha,
      appId: "prism-cloud-agent",
      appRunning: true,
      processRunning: true,
      processId: `pid-${id}`,
      egress: id === "10" || id === "11" ? "vultr" : "five-store",
    };
  }
  return {hosts};
}

function loadState() {
  if (!existsSync(statePath)) return initialState();
  return JSON.parse(readFileSync(statePath, "utf8"));
}

function saveState(state) {
  writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function shellTokens(command) {
  return [...command.matchAll(/'([^']*)'/g)].map(match => match[1]);
}

function valueOf(tokens, flag) {
  const index = tokens.indexOf(flag);
  return index >= 0 ? tokens[index + 1] : undefined;
}

function hostFromTarget(target) {
  const octet = Number(String(target).split(".").at(-1));
  return ["01", "02", "03", "04", "05", "10", "11", "windows"][octet - 10];
}

const argv = process.argv.slice(2);
const remoteCommand = argv.at(-1) ?? "";
const target = argv.at(-2) ?? "";
const tokens = shellTokens(remoteCommand);
const operation = tokens[1];
const hostId = valueOf(tokens, "--host") ?? hostFromTarget(target);
const state = loadState();
const vm = state.hosts[hostId];

function respond(body) {
  process.stdout.write(JSON.stringify({interface: "prism-ssh-mgmt-v1", hostId, ...body}));
}

if (!hostId || (hostId !== "windows" && !vm)) {
  console.error("unknown fake ssh host");
  process.exit(2);
}

if (operation === "backup") {
  respond({
    version: vm.version,
    appId: vm.appId,
    appRunning: vm.appRunning,
    egress: vm.egress,
    managementReachable: true,
  });
} else if (operation === "egress-destination") {
  const destination = valueOf(tokens, "--destination");
  respond({
    appId: vm.appId,
    processRunning: vm.processRunning,
    destination,
    egress: destination === "overseas" ? "vultr" : "five-store",
    evidenceId: `fake-${hostId}-${destination}`,
    observedAt: Date.now(),
    usedDirect: false,
  });
} else if (operation === "verify-artifact") {
  respond({version: valueOf(tokens, "--version"), sha256: valueOf(tokens, "--sha256")});
} else if (operation === "stage-install") {
  vm.version = valueOf(tokens, "--version");
  vm.sha256 = valueOf(tokens, "--sha256");
  vm.appId = valueOf(tokens, "--app-id");
  vm.appRunning = true;
  vm.processRunning = true;
  vm.processId = `pid-${hostId}`;
  saveState(state);
  respond({staged: true, version: vm.version, sha256: vm.sha256});
} else if (operation === "version") {
  respond({
    version: vm.version,
    processRunning: vm.processRunning,
    processId: vm.processId,
    processName: "prism-cloud-agent",
    serviceUnit: "prism-cloud-agent.service",
    sha256: vm.sha256,
  });
} else if (operation === "egress") {
  respond({
    appId: vm.appId,
    processRunning: vm.processRunning,
    egress: vm.egress,
    evidenceId: `fake-${hostId}-egress`,
    observedAt: Date.now(),
    usedDirect: false,
  });
} else if (operation === "restore") {
  const encoded = valueOf(tokens, "--snapshot-base64url");
  const snapshot = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  Object.assign(vm, snapshot);
  vm.processRunning = snapshot.appRunning === true;
  vm.processId = vm.processRunning ? `pid-${hostId}` : "";
  saveState(state);
  respond({restored: true});
} else if (operation === "readonly-precheck") {
  respond({hostId, readonly: true});
} else {
  console.error(`unexpected fake ssh operation ${operation}`);
  process.exit(2);
}
