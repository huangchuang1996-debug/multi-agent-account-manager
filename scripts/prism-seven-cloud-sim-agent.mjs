#!/usr/bin/env node
// Independent simulation process for offline management tests. Not a live server.
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {createInterface} from "node:readline";

const hosts = {
  "01": fresh("01", "five-store"),
  "02": fresh("02", "five-store"),
  "03": fresh("03", "five-store"),
  "04": fresh("04", "five-store"),
  "05": fresh("05", "five-store"),
  "10": fresh("10", "vultr"),
  "11": fresh("11", "vultr"),
};

function fresh(hostId, egress) {
  return {
    hostId,
    version: "pkg-e04-0",
    appId: "prism-cloud-agent",
    appRunning: true,
    processRunning: true,
    egress,
    managementReachable: true,
  };
}

function reply(id, ok, result, error) {
  process.stdout.write(JSON.stringify(ok ? {id, ok, result} : {id, ok, error}) + "\n");
}

const lines = createInterface({input: process.stdin});
lines.on("line", line => {
  const message = JSON.parse(line);
  try {
    if (message.op === "verifyArtifact") {
      if (process.env.PRISM_SIM_BAD_ARTIFACT === "1") {
        reply(message.id, false, undefined, "远端制品校验失败");
        return;
      }
      const digest = createHash("sha256").update(readFileSync(message.path)).digest("hex");
      if (digest !== message.sha256 || digest !== process.env.PRISM_SIM_ARTIFACT_SHA256) {
        reply(message.id, false, undefined, "远端制品校验失败");
        return;
      }
      reply(message.id, true, {sha256: digest, version: message.version});
      return;
    }
    const host = hosts[message.hostId];
    if (message.op !== "restore" && message.op !== "verifyArtifact" && !host) {
      reply(message.id, false, undefined, "未知主机");
      return;
    }
    if (message.op === "backup") {
      reply(message.id, true, {...host});
      return;
    }
    if (message.op === "stageInstall") {
      if (process.env.PRISM_SIM_FAIL_HOST === message.hostId) {
        host.version = message.version;
        host.appId = message.appId;
        reply(message.id, false, undefined, `${message.hostId} 分阶段安装在写入后失败`);
        return;
      }
      host.version = process.env.PRISM_SIM_BAD_VERSION === message.hostId ? "pkg-mismatch" : message.version;
      host.appId = message.appId;
      host.processRunning = process.env.PRISM_SIM_STOP_HOST !== message.hostId;
      host.appRunning = host.processRunning;
      if (process.env.PRISM_SIM_DIRECT_HOST === message.hostId) host.egress = "direct";
      reply(message.id, true, {staged: true, hostId: message.hostId});
      return;
    }
    if (message.op === "probeVersion") {
      reply(message.id, true, {hostId: message.hostId, version: host.version, processRunning: host.processRunning});
      return;
    }
    if (message.op === "probeEgress") {
      reply(message.id, true, {
        hostId: message.hostId,
        appId: host.appId,
        processRunning: host.processRunning,
        egress: host.egress,
        usedDirect: host.egress === "direct",
      });
      return;
    }
    if (message.op === "restore") {
      const snapshot = message.snapshot;
      hosts[snapshot.hostId] = {
        ...snapshot,
        processRunning: snapshot.appRunning,
        managementReachable: true,
      };
      reply(message.id, true, {restored: snapshot.hostId});
      return;
    }
    reply(message.id, false, undefined, "未知操作");
  } catch (error) {
    reply(message.id, false, undefined, error instanceof Error ? error.message : String(error));
  }
});
