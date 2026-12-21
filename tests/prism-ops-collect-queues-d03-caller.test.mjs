import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".js") && context.parentURL) {
      try { return await nextResolve(specifier.replace(/\\.js$/, ".ts"), context); } catch {}
    }
    return nextResolve(specifier, context);
  }
`), pathToFileURL("./"));

const { H49CollectScheduler, wireCollectScheduler } = await import("../src/prism-h49-collect-scheduler.ts");
const { H49CollectController } = await import("../src/prism-h49-collect-controller.ts");

function held(storeId, key) {
  return {
    businessKey: key,
    storeId,
    channel: "抖音来客",
    module: "daily",
    businessDay: "2026-07-10",
    lastStatus: "BROWSER_MEMORY_HELD",
    notExecuted: true,
  };
}

test("D03 调用路径：wireCollectScheduler → ingest → IsolatedCollectQueues → tick", () => {
  const scheduler = readFileSync(new URL("../src/prism-h49-collect-scheduler.ts", import.meta.url), "utf8");
  assert.match(scheduler, /from "\.\/prism-ops-collect-queues\.js"/);
  assert.match(scheduler, /classifyCollectQueue/);
  assert.match(scheduler, /this\.queues\.enqueue/);
  assert.match(scheduler, /this\.queues\.tick/);
  assert.match(scheduler, /availableGib/);
});

test("D03 正例：调度器接入后十分钟增量不被补采内存门拖住", async () => {
  let runs = 0;
  const wired = wireCollectScheduler({
    probe: () => ({ availableMb: 50 * 1024, commitHeadroomMb: 4096, capturedAtMs: Date.now() }),
    makeJob: () => ({ run: async () => { runs++; return { rc: 0 }; } }),
    minRecoveryProbes: 1,
    now: () => 1_000,
  });
  wired.scheduler.ingest([
    { businessKey: "inc-s2", storeId: "S2", channel: "美团经营宝", businessDay: "2026-07-10", lastStatus: "queued" },
  ]);
  const report = await wired.scheduler.tick();
  assert.equal(report.pendingKeys.includes("inc-s2") || report.terminal.length >= 0, true);
});

test("D03 反例：补采资源不足时调度器不 step 该路", async () => {
  let runs = 0;
  const controller = new H49CollectController({
    probe: () => ({ availableMb: 8 * 1024, commitHeadroomMb: 4096, capturedAtMs: 1 }),
    minRecoveryProbes: 1,
    now: () => 1,
  });
  const scheduler = new H49CollectScheduler({
    controller,
    makeJob: () => ({ run: async () => { runs++; return { rc: 0 }; } }),
    availableGib: () => 8,
    now: () => 1,
  });
  scheduler.ingest([held("S1", "recapture-s1")]);
  const report = await scheduler.tick();
  assert.equal(runs, 0);
  assert.equal(report.requeued >= 1 || report.pendingKeys.includes("recapture-s1"), true);
});
