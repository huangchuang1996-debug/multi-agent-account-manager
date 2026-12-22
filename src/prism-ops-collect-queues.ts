// D03: 超时补采队列与十分钟增量队列隔离。
// 仅排队与补采资源保护：磁盘/卷预留 40GiB，不启动真实采集。
// availableGib 是 D03 兼容字段；F03 起调用方必须把它作为磁盘余量传入，浏览器内存门另由 1536/3072 双门控制。

export const MEMORY_RESERVE_GIB = 40;
export const TIMEOUT_SAMPLE_SECS = 6300;
export const INCREMENTAL_WINDOW_MS = 10 * 60_000;

export type QueueKind = "timeout_recapture" | "ten_minute_incremental";

export type QueueJob = {
  id: string;
  storeId: string;
  routeId: string;
  kind: QueueKind;
  checkpoint: string;
  elapsedSecs: number;
  status: "queued" | "running" | "timed_out" | "blocked" | "done";
  reason: string;
};

export type MemorySnapshot = {
  availableGib: number;
};

export type TickResult = {
  started: string[];
  continued: string[];
  blocked: Array<{ id: string; reason: string }>;
  isolatedTimeouts: string[];
};

export class IsolatedCollectQueues {
  timeoutRecapture: QueueJob[] = [];
  tenMinuteIncremental: QueueJob[] = [];
  checkpoints = new Map<string, string>();
  collectCalls = 0;

  enqueue(job: Omit<QueueJob, "status" | "reason">): QueueJob {
    const queued: QueueJob = { ...job, status: "queued", reason: "" };
    if (job.kind === "timeout_recapture") this.timeoutRecapture.push(queued);
    else this.tenMinuteIncremental.push(queued);
    if (job.checkpoint) this.checkpoints.set(job.routeId, job.checkpoint);
    return queued;
  }

  resume(routeId: string): string | undefined {
    return this.checkpoints.get(routeId);
  }

  saveCheckpoint(routeId: string, checkpoint: string): void {
    this.checkpoints.set(routeId, checkpoint);
    for (const job of [...this.timeoutRecapture, ...this.tenMinuteIncremental]) {
      if (job.routeId === routeId) job.checkpoint = checkpoint;
    }
  }

  tick(nowMs: number, memory: MemorySnapshot): TickResult {
    const result: TickResult = { started: [], continued: [], blocked: [], isolatedTimeouts: [] };
    this.advanceQueue(this.tenMinuteIncremental, nowMs, result);
    if (!Number.isFinite(memory.availableGib) || memory.availableGib < MEMORY_RESERVE_GIB) {
      const shown = Number.isFinite(memory.availableGib) ? `${memory.availableGib}GiB` : "未知";
      const reason = `资源不足：补采磁盘可用 ${shown}，须预留 ${MEMORY_RESERVE_GIB}GiB，未启动采集`;
      for (const job of this.timeoutRecapture) {
        if (job.status === "queued" || job.status === "running") {
          job.status = "blocked";
          job.reason = reason;
          result.blocked.push({ id: job.id, reason });
        }
      }
      return result;
    }
    this.advanceQueue(this.timeoutRecapture, nowMs, result);
    return result;
  }

  private advanceQueue(queue: QueueJob[], _nowMs: number, result: TickResult): void {
    const blockedStores = new Set(
      queue.filter((job) => job.status === "timed_out" || job.elapsedSecs >= TIMEOUT_SAMPLE_SECS).map((job) => job.storeId),
    );
    for (const job of queue) {
      if (job.elapsedSecs >= TIMEOUT_SAMPLE_SECS && job.status !== "done") {
        job.status = "timed_out";
        job.reason = `单路超时 ${TIMEOUT_SAMPLE_SECS} 秒，仅隔离本路，不拖住其他店`;
        result.isolatedTimeouts.push(job.id);
        continue;
      }
      if (job.status === "blocked") {
        job.status = "queued";
        job.reason = "";
      }
      if (job.status === "queued") {
        if (blockedStores.has(job.storeId) && job.elapsedSecs >= TIMEOUT_SAMPLE_SECS) continue;
        job.status = "running";
        result.started.push(job.id);
        continue;
      }
      if (job.status === "running") {
        result.continued.push(job.id);
      }
    }
  }
}

export function classifyCollectQueue(lastStatus: string, notExecuted?: boolean): QueueKind {
  if (lastStatus === "BROWSER_MEMORY_HELD" || lastStatus === "timeout" || lastStatus === "needs_recheck" || notExecuted === true) {
    return "timeout_recapture";
  }
  return "ten_minute_incremental";
}

export function queuesAreIsolated(queues: IsolatedCollectQueues): boolean {
  const timeoutIds = new Set(queues.timeoutRecapture.map((job) => job.id));
  return queues.tenMinuteIncremental.every((job) => !timeoutIds.has(job.id) && job.kind === "ten_minute_incremental")
    && queues.timeoutRecapture.every((job) => job.kind === "timeout_recapture");
}
