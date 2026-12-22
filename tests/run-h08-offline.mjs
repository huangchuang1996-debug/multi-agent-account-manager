// H08 离线回归运行器：不依赖任何预存构建产物。
// 1) 删除可能过期的 dist-teamv2.mjs；2) 用仓内 esbuild 从当前源码重新打包；
// 3) 跑全部 H08 测试。用法：node tests/run-h08-offline.mjs
import { rmSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const dist = join(repoRoot, "dist-teamv2.mjs");

// 从不信任预存产物：无论是否存在一律删除重建
if (existsSync(dist)) {
  rmSync(dist);
  console.log("[h08] 已删除预存 dist-teamv2.mjs（防过期产物污染）");
}

const esbuildBin = join(repoRoot, "node_modules", ".bin", "esbuild");
if (!existsSync(esbuildBin)) {
  console.error("[h08] 仓内 node_modules/.bin/esbuild 不存在；请先安装仓开发依赖（本测试不代为安装）");
  process.exit(2);
}
execFileSync(esbuildBin, [
  join(repoRoot, "src", "prism-team-v2.ts"),
  "--format=esm",
  `--outfile=${dist}`,
  "--log-level=error",
], { stdio: "inherit" });
console.log("[h08] 已从当前源码重新打包 dist-teamv2.mjs");

try {
  execFileSync(process.execPath, [
    "--experimental-strip-types", "--test",
    join(here, "prism-team-v2.test.mjs"),
    join(here, "h08-persona-init-scan.test.mjs"),
  ], { stdio: "inherit" });
  console.log("[h08] 全部离线回归通过");
} catch {
  process.exit(1);
}
