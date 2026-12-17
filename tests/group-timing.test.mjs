import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
const bundle = await build({ entryPoints: ["src/group-timing.ts"], write: false, bundle: true, format: "esm", platform: "node" });
globalThis.document = { documentElement: {} };
const { describeTiming, createTimingView } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
test("each stage is a duration and first text is cumulative, not the queue time", () => {
  const summary = describeTiming([["context",20],["connecting",100],["thread",1900],["response",2000],["first",3100],["end",4050]]);
  assert.equal(summary.summary, "首段 3.1 秒 · 共 4.0 秒");
  assert.ok(summary.details.includes("接续预热 1.8 秒"));
  assert.ok(summary.details.includes("等待首段 1.1 秒"));
  assert.equal(describeTiming([["context",1],["route",10],["end",110]]).summary,"共 0.11 秒");
  assert.equal(describeTiming([["context",5],["response",120]]).summary,"等待首段");
});
test("exclude invalid or out-of-order stage data and escape display text", () => {
  for (const data of [[], [["unknown", 0]], [["<b>", 2]], [["end", -2]], [["first",10],["end",9]], [["end",0],["response",1]]]) {
    assert.equal(describeTiming(data), null);
  }
  const view = createTimingView();
  assert.match(view.record("one", ["g","m",[["context",1],["end",2]]]), /&lt;0.01/);
});
test("independent groups, bounded storage, no data retained across owners", () => {
  const view = createTimingView();
  const event = n => ["g", String(n), [["context",1],["ready",2],["end",20]]];
  for(let i=0; i<129; i++) view.record("one",event(i));
  assert.equal(view.get("one","g","0"),"");
  assert.equal(view.get("one","another","128"),"");
  assert.match(view.get("one","g","128"),/连接已就绪/);
  assert.equal(view.get("two","g","128"),"");
  assert.equal(view.get("one","g","128"),"");
  assert.equal(view.record("team:unauth", event(1)),"");
});
