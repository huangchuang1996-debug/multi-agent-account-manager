#!/usr/bin/env node
// C24-G06 封装入口离线预检。只检查工具链与脚本入口，不启动构建、签名或安装。

import {existsSync, accessSync, constants} from "node:fs";
import {homedir} from "node:os";
import {delimiter, join, resolve} from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {realpathSync} from "node:fs";

export const TOOL = "prism-c24-g06-packaging-precheck";

const isExec = (p) => {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

function which(name, pathEnv = process.env.PATH ?? "") {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (isExec(candidate)) return candidate;
  }
  return "";
}

function firstExec(candidates) {
  for (const candidate of candidates) {
    if (candidate && isExec(candidate)) return candidate;
  }
  return "";
}

export function discoverMakensis(env = process.env) {
  if (env.PRISM_MAKENSIS && isExec(env.PRISM_MAKENSIS)) return env.PRISM_MAKENSIS;
  const fromPath = which("makensis", env.PATH);
  if (fromPath) return fromPath;
  return firstExec([
    join(homedir(), "bin/makensis"),
    join(homedir(), ".local/bin/makensis"),
    "/opt/homebrew/bin/makensis",
    "/usr/local/bin/makensis",
  ]);
}

export function discoverCrossShim(env = process.env) {
  const shim = env.PRISM_CROSS_SHIM || "/tmp/cross-shim";
  return isExec(join(shim, "link-xwin")) ? shim : "";
}

export function discoverWinres(env = process.env) {
  if (env.PRISM_WINRES_BIN && existsSync(join(env.PRISM_WINRES_BIN, "llvm-rc"))) return env.PRISM_WINRES_BIN;
  return firstExec([
    join(homedir(), "bin/llvm-rc"),
    join(homedir(), ".local/bin/llvm-rc"),
    "/opt/homebrew/bin/llvm-rc",
    "/usr/local/bin/llvm-rc",
  ]).replace(/\/llvm-rc$/, "");
}

export function discoverNamedTool(name, envKey, env = process.env) {
  if (env[envKey]) {
    const direct = env[envKey];
    if (isExec(direct)) return direct;
    if (isExec(join(direct, name))) return join(direct, name);
  }
  const fromPath = which(name, env.PATH);
  if (fromPath) return fromPath;
  return firstExec([
    join(homedir(), "bin", name),
    join(homedir(), ".local/bin", name),
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
  ]);
}

export function windowsPackagingPrecheck(env = process.env) {
  const errors = [];
  const hints = [];
  const shim = discoverCrossShim(env);
  const winres = discoverWinres(env);
  const makensis = discoverMakensis(env);
  if (!shim) {
    errors.push("cross-shim-missing");
    hints.push("export PRISM_CROSS_SHIM=<xwin shim 目录>（需含 link-xwin/clang-cl/llvm-lib）");
  }
  if (!winres) {
    errors.push("llvm-rc-missing");
    hints.push("export PRISM_WINRES_BIN=<含 llvm-rc 的目录>");
  }
  if (!makensis) {
    errors.push("makensis-ENOENT");
    hints.push("安装 nsis 入 PATH，或 export PRISM_MAKENSIS=<makensis 可执行文件路径>");
  }
  const pathHasMakensis = Boolean(which("makensis", env.PATH));
  const pathHasMakensisExe = Boolean(which("makensis.exe", env.PATH));
  const warnings = [];
  if (makensis && (!pathHasMakensis || !pathHasMakensisExe)) {
    warnings.push("makensis-not-on-path-for-tauri");
    hints.push("已发现 makensis，但 PATH 尚无 makensis/makensis.exe。Tauri 交叉打包会 spawn makensis.exe 并 ENOENT；真实入口 scripts/build-windows-nsis.sh 必须注入二者后再构建");
  }
  return {
    tool: TOOL,
    platform: "windows",
    ok: errors.length === 0,
    startedBuild: false,
    signed: false,
    installed: false,
    discovered: {
      shim: shim || null,
      winres: winres || null,
      makensis: makensis || null,
      pathMakensis: pathHasMakensis,
      pathMakensisExe: pathHasMakensisExe,
    },
    errors,
    warnings,
    hints,
  };
}

export function iosPackagingPrecheck(env = process.env) {
  const errors = [];
  const hints = [];
  const go = discoverNamedTool("go", "PRISM_GO_BIN", env);
  const xcodegen = discoverNamedTool("xcodegen", "PRISM_XCODEGEN_BIN", env);
  const xcodebuild = which("xcodebuild", env.PATH) || (existsSync("/usr/bin/xcodebuild") ? "/usr/bin/xcodebuild" : "");
  if (!go) {
    errors.push("go-missing");
    hints.push("安装 go 入 PATH，或 export PRISM_GO_BIN=<go 的 bin 目录>");
  }
  if (!xcodegen) {
    errors.push("xcodegen-missing");
    hints.push("brew install xcodegen，或 export PRISM_XCODEGEN_BIN=<xcodegen 的 bin 目录>");
  }
  if (!xcodebuild) {
    errors.push("xcodebuild-missing");
    hints.push("需要本机 Xcode 命令行工具中的 xcodebuild；本预检不启动构建");
  }
  return {
    tool: TOOL,
    platform: "ios",
    entry: "scripts/build-ios-ipa.sh",
    retiredEntry: "scripts/build-ios-unsigned.sh",
    ok: errors.length === 0,
    startedBuild: false,
    signed: false,
    installed: false,
    discovered: {go: go || null, xcodegen: xcodegen || null, xcodebuild: xcodebuild || null},
    errors,
    hints,
    note: "build-ios-unsigned.sh 已失效，真实入口是 build-ios-ipa.sh。未签名产物不得记为实机安装证据。",
  };
}

export function retiredIosUnsignedPrecheck() {
  return {
    tool: TOOL,
    platform: "ios",
    entry: "scripts/build-ios-unsigned.sh",
    ok: false,
    retired: true,
    startedBuild: false,
    errors: ["ios-unsigned-script-retired"],
    hints: ["请改用 scripts/build-ios-ipa.sh --precheck 或 scripts/build-ios-ipa.sh"],
    note: "旧脚本依赖不可达的 tauri xcode-script cli-options，禁止继续当作可用入口。",
  };
}

function parseArgs(argv) {
  const opts = {windows: false, ios: false, retiredIos: false, json: false};
  for (const arg of argv) {
    if (arg === "--windows") opts.windows = true;
    else if (arg === "--ios") opts.ios = true;
    else if (arg === "--retired-ios") opts.retiredIos = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`unknown arg: ${arg}`);
  }
  return opts;
}

export function runCli(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    console.error(String(error.message || error));
    return 2;
  }
  if (opts.help || (!opts.windows && !opts.ios && !opts.retiredIos)) {
    console.log("usage: node scripts/prism-c24-g06-packaging-precheck.mjs --windows|--ios|--retired-ios [--json]");
    return opts.help ? 0 : 2;
  }
  const result = opts.retiredIos
    ? retiredIosUnsignedPrecheck()
    : opts.windows
      ? windowsPackagingPrecheck()
      : iosPackagingPrecheck();
  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`${TOOL}: ${result.platform} precheck ${result.ok ? "PASSED" : "FAILED"} (build not started)`);
    for (const error of result.errors) console.log(`  FAIL ${error}`);
    for (const warning of result.warnings ?? []) console.log(`  WARN ${warning}`);
    for (const hint of result.hints) console.log(`  hint ${hint}`);
  }
  return result.ok ? 0 : 2;
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isDirectRun()) process.exitCode = runCli();
