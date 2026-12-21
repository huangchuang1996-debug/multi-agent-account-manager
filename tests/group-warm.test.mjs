import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
const bundle = await build({ entryPoints: ["src/group-warm.ts"], write: false, bundle: true, format: "esm", platform: "node" });
const { createWarmScheduler } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

test("continuous typing retains the first deadline and the latest composer", () => {
  const timers = [], calls = [];
  const warm = createWarmScheduler(fn => timers.push(fn), () => assert.fail("unexpected cancellation"));
  for (let i=0; i<100; i++) warm.schedule("a", () => calls.push(i));
  assert.equal(timers.length, 1);
  timers[0]();
  assert.deepEqual(calls, [99]);
});

test("switching targets or leaving cancels queued callbacks, including stale timers", () => {
  const timers = [], stopped = [], calls = [];
  const warm = createWarmScheduler(fn => timers.push(fn), id => stopped.push(id));
  for (const key of ["a", "b", "a"]) warm.schedule(key, () => calls.push(key));
  timers.forEach(fn => fn());
  warm.schedule("c", () => calls.push("c"));
  warm.cancel();
  timers.at(-1)();
  assert.deepEqual(stopped, [1,2,4]);
  assert.deepEqual(calls, ["a"]);
});
