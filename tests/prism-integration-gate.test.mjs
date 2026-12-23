import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// 集成门禁：任何后续并入不得夹带版本回退、品牌回退或安全纪律回退。
// 本文件只声明客观事实契约，离线可机读，与实机验收分开。
const read = (p) => readFileSync(p, "utf8");
const json = (p) => JSON.parse(read(p));

test("version pins never regress below the locked delivery baseline", () => {
  assert.equal(json("src-tauri/tauri.conf.json").version, "0.9.0");
  assert.equal(json("src-tauri/tauri.desktop.conf.json").version, "4.0.0");
  assert.equal(json("package.json").version, "0.9.0");
  const cargo = read("src-tauri/Cargo.toml");
  assert.match(cargo, /^version = "0\.9\.0"/m);
  const pkg = json("package.json");
  assert.equal(pkg.version, json("src-tauri/tauri.conf.json").version, "package.json and base tauri conf must not drift");
});

test("shipping brand does not regress to the legacy display name", () => {
  for (const f of ["src/main.ts", "src/locales/en.ts", "src/i18n.ts"]) {
    const src = read(f);
    assert.equal(src.includes("叠号"), false, `${f} must stay free of legacy brand in user-visible strings`);
  }
  // 内部技术标识有意保留（数据与协议连续性），不算回退
  const main = read("src/main.ts");
  assert.match(main, /折光/);
});

test("sync startup wiring does not regress: initial pull stays triggered", () => {
  const mod = read("src-tauri/src/session_manager/mod.rs");
  assert.match(mod, /run_cloud_auto_pull\(&app_pull, true\)/);
  const cloud = read("src-tauri/src/session_manager/cloud_sync.rs");
  assert.match(cloud, /if !locked\.conflicts\.is_empty\(\)/, "conflict guard must survive future integration");
});

test("G07 honesty discipline does not regress", () => {
  const rust = read("src-tauri/src/prism_devices.rs");
  assert.doesNotMatch(rust, /view_only_running: (false|true)/, "view-only state must never be fabricated");
  const panel = read("src/prism-ops-schedule.ts");
  assert.match(panel, /startG07RetryHost\(ctx\)/, "autonomous retry host wiring must survive");
  assert.match(panel, /G07_RETRY_HOST_MS=60_000/);
});

test("unsigned artifacts never claim production acceptance", () => {
  const acc = read("night/ACCEPTANCE.md");
  assert.match(acc, /不得把分支交付、离线测试或发布版编译算作实机通过/);
  const pkg = readFileSync("scripts/prism-h09-packaging-contract.mjs", "utf8");
  assert.match(pkg, /0\.9\.0/);
});
