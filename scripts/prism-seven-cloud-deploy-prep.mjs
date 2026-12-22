#!/usr/bin/env node
// Offline-only R76 deployment preparation gate. This command never opens SSH,
// never calls a host, never installs a package, and never marks acceptance rows passed.
import {readFileSync} from "node:fs";
import {
  buildAcceptance187Prep,
  buildGrayRolloutPlan,
  evaluateFleetPreflight,
} from "../src/prism-seven-cloud-fleet-prep.ts";
import {validateSshManagementConfig} from "../src/prism-seven-cloud-ssh-mgmt.ts";
import {assessExecutorAuthority} from "./prism-executor-authority.mjs";

function valueOf(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function loadJson(path, label, reasons) {
  if (!path) {
    reasons.push(`缺少 ${label}`);
    return undefined;
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    reasons.push(`${label} 无法读取或不是 JSON: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

function print(payload) {
  console.log(JSON.stringify({
    offlineOnly: true,
    deploymentClaimed: false,
    serverAvailability: "unverified",
    ...payload,
  }, null, 2));
}

function main() {
  const action = valueOf("--action") ?? "schema";
  const nowFlag = valueOf("--now");
  const now = nowFlag === undefined ? Date.now() : Number(nowFlag);
  if (!Number.isFinite(now)) {
    print({ok: false, action, reasons: ["--now 必须是数字毫秒时间"]});
    return 1;
  }

  if (action === "checklist") {
    print({ok: true, action, acceptance187: buildAcceptance187Prep()});
    return 0;
  }

  if (action === "schema") {
    print({
      ok: true,
      action,
      requiredInputs: [
        "--inventory 八机只读清单 JSON（prism-fleet-readonly-v1）",
        "--executor-authority 执行权/机队快照 JSON（由既有授权管理面导出）",
        "--ssh-config 八机独立 SSH 非密配置 JSON（prism-seven-cloud-ssh-v1）",
      ],
      grayPlan: buildGrayRolloutPlan(),
      acceptance187: buildAcceptance187Prep(),
      authorizationRequired: [
        "真实 SSH 端点、known_hosts、操作员批准文件和维护窗口",
        "真实制品库、有效签名证据和 SHA-256 来源",
        "真实业务进程境内外授权检测端",
      ],
      note: "本命令只验证离线输入形状与阻断条件，不连接任何机器。",
    });
    return 0;
  }

  if (action !== "precheck") {
    print({ok: false, action, reasons: ["未知动作，可用: schema | checklist | precheck"]});
    return 2;
  }

  const reasons = [];
  const inventory = loadJson(valueOf("--inventory"), "八机只读清单 --inventory", reasons);
  const authorityInput = loadJson(valueOf("--executor-authority"), "执行权快照 --executor-authority", reasons);
  const sshInput = loadJson(valueOf("--ssh-config"), "SSH 非密配置 --ssh-config", reasons);

  const sshValidation = sshInput === undefined
    ? {ok: false, reasons: ["缺少 SSH 非密配置"], warnings: []}
    : validateSshManagementConfig(sshInput);

  const targetArtifact = sshValidation.ok && sshValidation.config
    ? {
      artifactId: sshValidation.config.artifact.artifactId,
      version: sshValidation.config.artifact.version,
      sha256: sshValidation.config.artifact.sha256,
      sourceKind: sshValidation.config.artifact.source.kind,
      sourceRef: sshValidation.config.artifact.source.uri,
      signatureState: sshValidation.config.artifact.signature.state,
      installable: sshValidation.config.artifact.signature.installable,
    }
    : undefined;

  const fleet = evaluateFleetPreflight({inventory, targetArtifact, now});
  const executorAuthority = authorityInput === undefined
    ? {ok: false, errors: [{message: "缺少执行权快照"}], warnings: [], checks: []}
    : assessExecutorAuthority(authorityInput, {now, requireFleet: true});

  const allReasons = [
    ...reasons,
    ...sshValidation.reasons,
    ...fleet.reasons,
    ...(executorAuthority.errors ?? []).map(error => error.message ?? String(error)),
  ];
  const ok = reasons.length === 0 && sshValidation.ok === true && fleet.ok === true && executorAuthority.ok === true;

  print({
    ok,
    action,
    reasons: allReasons,
    sshConfig: {
      ok: sshValidation.ok === true,
      reasons: sshValidation.reasons,
      warnings: sshValidation.warnings,
    },
    fleet,
    executorAuthority,
    grayPlan: buildGrayRolloutPlan(),
    acceptance187: buildAcceptance187Prep(),
    note: ok
      ? "离线材料和阻断条件检查通过；仍未连接 SSH、未验证真实服务器、未部署、未安装、187 项未测。"
      : "存在阻断项；不得进入真实部署或扩面。",
  });
  return ok ? 0 : 1;
}

process.exitCode = main();
