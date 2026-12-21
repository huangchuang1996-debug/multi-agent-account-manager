import test from "node:test";
import assert from "node:assert/strict";
// H41c 接线验证：静态核验 prism-ui.ts 接线点存在且默认关闭（避免重渲染整套UI的高成本）
import {readFileSync} from "node:fs";
const ui=readFileSync("src/prism-ui.ts","utf8");

test("prism-ui接线：import/subTabs条件项/body分支/bind四处全部就位",()=>{
  assert.match(ui,/import \{ renderHivePanel, bindHivePanel \} from "\.\/prism-hive-panel"/,"import");
  assert.match(ui,/hiveLabOpen\(state\)\)tabs\.push\(\["hivelab","蜂巢实验室"\]\)/,"subTabs条件项");
  assert.match(ui,/tab === "hivelab"/,"body分支");
  assert.match(ui,/bindHivePanel\((ctx|\{\.\.\.ctx)/,"bind挂接");
});

test("默认关闭保护：settings严格===true 或 测试通道显式标记,非truthy即开",()=>{
  // 生产路径:settings.hiveLabEnabled严格布尔(默认undefined即关);
  // 测试通道:localStorage显式"1"标记——复现入口,仅测试构建手动开启
  assert.match(ui,/hiveLabEnabled === true/,"settings严格布尔");
  assert.match(ui,/localStorage\.getItem\("prism\.hiveLab"\) === "1"/,"测试通道显式标记");
  assert.doesNotMatch(ui,/if\(state\.settings\?\.hiveLabEnabled\)/,"不得truthy判断");
});

test("未启用时分支显示诚实说明而非空白或伪造面板",()=>{
  assert.match(ui,/蜂巢实验室未启用。属隔离测试入口/,"诚实说明文案");
});

test("可回退性：蜂巢接线集中于4处显式调用点，revert单提交即回退",()=>{
  const hits=ui.split("\n").filter(l=>l.includes("HivePanel")||l.includes("hivelab")).length;
  assert.ok(hits<=8,`接线点${hits}处受控（非散落改到处）`);
});
