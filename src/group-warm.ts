// Keep the first deadline while typing to the same recipients. A new
// render may replace the composer, so use the latest visibility check.
export function createWarmScheduler(
  start = (run: () => void) => window.setTimeout(run, 180),
  stop = (timer: number) => window.clearTimeout(timer),
) {
  type Job = { key: string; run: () => void; timer: number };
  let pending: Job | undefined;
  function cancel() {
    if (pending) stop(pending.timer);
    pending = undefined;
  }
  function schedule(key: string, run: () => void) {
    if (pending?.key === key) {
      pending.run = run;
      return;
    }
    cancel();
    const job: Job = { key, run, timer: 0 };
    pending = job;
    job.timer = start(() => {
      if (pending !== job) return;
      pending = undefined;
      job.run();
    });
  }
  return { schedule, cancel };
}
