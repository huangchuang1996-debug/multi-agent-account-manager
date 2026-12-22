import test from "node:test";
import assert from "node:assert/strict";
import {
  INCREMENTAL_WINDOW_MS,
  IsolatedCollectQueues,
  MEMORY_RESERVE_GIB,
  TIMEOUT_SAMPLE_SECS,
  queuesAreIsolated,
} from "../src/prism-ops-collect-queues.ts";

function job(partial) {
  return {
    elapsedSecs: 0,
    checkpoint: "ckpt-0",
    ...partial,
  };
}

test("D03 超时补采队列与十分钟增量队列隔离", () => {
  const queues = new IsolatedCollectQueues();
  queues.enqueue(job({ id: "t1", storeId: "S1", routeId: "S1-dy", kind: "timeout_recapture" }));
  queues.enqueue(job({ id: "i1", storeId: "S2", routeId: "S2-mt", kind: "ten_minute_incremental" }));
  assert.equal(queues.timeoutRecapture.length, 1);
  assert.equal(queues.tenMinuteIncremental.length, 1);
  assert.equal(queuesAreIsolated(queues), true);
  assert.equal(INCREMENTAL_WINDOW_MS, 600_000);
});

test("D03 单路 6300 秒超时不拖住其他店", () => {
  const queues = new IsolatedCollectQueues();
  queues.enqueue(job({
    id: "slow",
    storeId: "S1",
    routeId: "S1-dy",
    kind: "timeout_recapture",
    elapsedSecs: TIMEOUT_SAMPLE_SECS,
  }));
  queues.enqueue(job({
    id: "other",
    storeId: "S2",
    routeId: "S2-dy",
    kind: "timeout_recapture",
    elapsedSecs: 12,
  }));
  queues.enqueue(job({
    id: "inc",
    storeId: "S3",
    routeId: "S3-mt",
    kind: "ten_minute_incremental",
  }));
  const tick = queues.tick(1, { availableGib: 64 });
  assert.deepEqual(tick.isolatedTimeouts, ["slow"]);
  assert.equal(tick.started.includes("other"), true);
  assert.equal(tick.started.includes("inc"), true);
  assert.equal(queues.timeoutRecapture.find((item) => item.id === "slow")?.status, "timed_out");
  assert.equal(queues.collectCalls, 0);
});

test("D03 断点可续", () => {
  const queues = new IsolatedCollectQueues();
  queues.enqueue(job({
    id: "r1",
    storeId: "S4",
    routeId: "S4-dy",
    kind: "timeout_recapture",
    checkpoint: "page-3",
  }));
  queues.saveCheckpoint("S4-dy", "page-7");
  assert.equal(queues.resume("S4-dy"), "page-7");
  const resumed = new IsolatedCollectQueues();
  resumed.enqueue(job({
    id: "r1b",
    storeId: "S4",
    routeId: "S4-dy",
    kind: "timeout_recapture",
    checkpoint: queues.resume("S4-dy"),
  }));
  assert.equal(resumed.resume("S4-dy"), "page-7");
});

test("D03 资源不足有原因且不真跑采集", () => {
  const queues = new IsolatedCollectQueues();
  queues.enqueue(job({ id: "need-mem", storeId: "S5", routeId: "S5-dy", kind: "timeout_recapture" }));
  const tick = queues.tick(1, { availableGib: MEMORY_RESERVE_GIB - 1 });
  assert.equal(tick.started.length, 0);
  assert.equal(tick.blocked.length, 1);
  assert.match(tick.blocked[0].reason, /资源不足/);
  assert.match(tick.blocked[0].reason, /磁盘/);
  assert.match(tick.blocked[0].reason, /40GiB/);
  assert.equal(queues.collectCalls, 0);
});

test("D03 内存恢复后可继续排队，仍不采集", () => {
  const queues = new IsolatedCollectQueues();
  queues.enqueue(job({ id: "later", storeId: "S6", routeId: "S6-dy", kind: "timeout_recapture" }));
  queues.tick(1, { availableGib: 8 });
  const tick = queues.tick(2, { availableGib: 48 });
  assert.equal(tick.started.includes("later"), true);
  assert.equal(queues.collectCalls, 0);
});
