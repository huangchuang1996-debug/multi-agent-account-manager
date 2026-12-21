import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

// H48-A：02 六店巡检必须有最小管理入口，且入口只允许状态/启用/关闭，
// 不能暴露任意文本派发或手动 tick。
test("02 六店巡检入口接线且动作受限",()=>{
  const panel=readFileSync("src/prism-ops-schedule.ts","utf8");
  const business=readFileSync("src/prism-business.ts","utf8");
  const ui=readFileSync("src/prism-ui.ts","utf8");
  assert.match(panel,/prism_ops_report/);
  assert.match(panel,/action:"status"/);
  assert.match(panel,/enable/);
  assert.match(panel,/disable/);
  assert.doesNotMatch(panel,/action:"tick"|send_direct_message|send_cue_direct_message/);
  assert.match(panel,/queuedTasks|activeTasks|coverage/);
  assert.ok(business.includes("data-ops-schedule"));
  assert.match(ui,/import \{ bindOpsSchedule \} from "\.\/prism-ops-schedule"/);
  assert.match(ui,/bindOpsSchedule\(ctx\)/);
});


// 巡检提示词只允许只读回执入账：不能沿用普通旁聊的自动批准、
// 媒体下载、动作块或读后追问链路。这里固定后端安全边界，防止回归成可执行通道。
test("02 六店巡检不走自动批准或本地动作链",()=>{
  const direct=readFileSync("src-tauri/src/session_manager/direct_chat.rs","utf8");
  assert.match(direct,/if daily \|\| ops_prompt \{\s*return initial_outcome;\s*\}/);
  assert.match(direct,/if ops_prompt \{[\s\S]{0,900}日报未确认|if ops_prompt \{[\s\S]{0,900}巡检未确认/);
});


test("02 六店巡检关闭不删除审计状态",()=>{
  const backend=readFileSync("src-tauri/src/session_manager/ops_report.rs","utf8");
  assert.doesNotMatch(backend,/remove_file/);
  assert.match(backend,/state\.enabled=false|state\.enabled = false/);
  assert.match(backend,/!state\.enabled/);
});


test("02 六店巡检状态显式列出两轮覆盖风险",()=>{
  const backend=readFileSync("src-tauri/src/session_manager/ops_report.rs","utf8");
  const panel=readFileSync("src/prism-ops-schedule.ts","utf8");
  assert.match(backend,/fn coverage_risk_stores/);
  assert.match(backend,/coverageRisk/);
  assert.match(backend,/2 \* sched::TEN_MINUTES_MS/);
  assert.match(panel,/coverageRisk/);
});


test("02 六店巡检重新启用时能发现既有巡检传输",()=>{
  const backend=readFileSync("src-tauri/src/session_manager/ops_report.rs","utf8");
  const start=backend.indexOf("fn wire_status");
  const end=backend.indexOf("fn queue_store_tasks",start);
  assert.ok(start>=0 && end>start);
  const body=backend.slice(start,end);
  assert.match(body,/topic_ids\.contains/);
  assert.doesNotMatch(body,/state\.tasks\.iter\(\)\.any/);
});


test("02 六店巡检严重负面会绑定源任务并入主聊即时队列",()=>{
  const backend=readFileSync("src-tauri/src/session_manager/ops_report.rs","utf8");
  assert.match(backend,/source_task_id/);
  assert.match(backend,/negative_alert/);
  assert.match(backend,/queue_negative_events/);
  assert.match(backend,/negative_events/);
});


test("02 六店巡检状态持续暴露排队和派发延误",()=>{
  const backend=readFileSync("src-tauri/src/session_manager/ops_report.rs","utf8");
  const panel=readFileSync("src/prism-ops-schedule.ts","utf8");
  assert.match(backend,/queuedWaitSeconds/);
  assert.match(backend,/maxDispatchDelaySeconds/);
  assert.match(panel,/queuedWaitSeconds/);
  assert.match(panel,/maxDispatchDelaySeconds/);
});


test("02 六店巡检过期任务显式登记且晚报本地按时生成",()=>{
  const backend=readFileSync("src-tauri/src/session_manager/ops_report.rs","utf8");
  const panel=readFileSync("src/prism-ops-schedule.ts","utf8");
  assert.match(backend,/expiredTasks/);
  assert.match(backend,/排队超过时限未派发/);
  assert.match(backend,/eveningReport/);
  assert.match(backend,/local_evening_report/);
  assert.match(panel,/expiredTasks/);
  assert.match(panel,/eveningReport/);
});

test("02 六店巡检负面按同卡更新与解除事件派发",()=>{
  const backend=readFileSync("src-tauri/src/session_manager/ops_report.rs","utf8");
  const schedule=readFileSync("src-tauri/src/session_manager/ops_schedule.rs","utf8");
  assert.match(backend,/update_negative_cards/);
  assert.match(backend,/update_live_sessions/);
  assert.match(backend,/alert_key/);
  assert.match(backend,/event_detail/);
  assert.match(schedule,/负面升级/);
  assert.match(schedule,/负面解除/);
});


test("02 六店巡检待审批不占传输且共用登录显式等待",()=>{
  const backend=readFileSync("src-tauri/src/session_manager/ops_report.rs","utf8");
  const panel=readFileSync("src/prism-ops-schedule.ts","utf8");
  assert.match(backend,/occupies_transport/);
  assert.match(backend,/parked_group_conflict/);
  assert.match(backend,/parkedTasks/);
  assert.match(backend,/不代批/);
  assert.doesNotMatch(backend,/auto_resolve_protocol|pick_decision|resolve_direct_approval/,"不得出现代批逻辑");
  assert.match(panel,/parkedTasks/);
});


test("02 六店接管状态机持久化代次与在途核销",()=>{
  const backend=readFileSync("src-tauri/src/session_manager/ops_report.rs","utf8");
  const schedule=readFileSync("src-tauri/src/session_manager/ops_schedule.rs","utf8");
  const panel=readFileSync("src/prism-ops-schedule.ts","utf8");
  assert.match(backend,/takeovers/);
  assert.match(backend,/takeover_blocked_reason/);
  assert.match(backend,/mark_in_flight|resolve_in_flight|mark_submission_unknown/);
  assert.match(backend,/suspend_expired/);
  assert.match(backend,/maintain_primary_record/);
  assert.match(backend,/takeover_evidence_ms/);
  assert.match(backend,/health_probe_streak|healthProbeStreak/);
  assert.match(backend,/readonly_verified|readonlyVerified/);
  assert.doesNotMatch(backend,/executor_evidence_ms/);
  assert.match(schedule,/EXECUTOR_STANDBY/);
  assert.match(schedule,/complete_handover/);
  assert.match(schedule,/maintain_primary_authority/);
  assert.match(schedule,/maintain_primary_record/);
  assert.match(schedule,/is_current_takeover_key/);
  assert.match(schedule,/shared_login_standby_held/);
  assert.match(schedule,/login_group/);
  assert.match(schedule,/record_health_probe/);
  assert.match(schedule,/mark_readonly_verified/);
  assert.match(schedule,/REQUIRED_HEALTH_PROBES/);
  assert.match(schedule,/EVIDENCE_CLOCK_SKEW_MS/);
  assert.match(schedule,/verified_receipt_platforms/);
  assert.match(schedule,/channel_evidence_ms/);
  assert.match(schedule,/format_channel_generations/);
  assert.match(schedule,/parse_channel_generations/);
  assert.match(schedule,/resume_standby/);
  assert.match(schedule,/apply_probe_report/);
  assert.match(schedule,/ProbeReport/);
  assert.match(schedule,/PROBE_REPORT_MAX_AGE_MS/);
  assert.match(schedule,/primary_probe_streak/);
  assert.match(schedule,/primary_readonly_verified/);
  assert.match(schedule,/last_standby_report_ms/);
  assert.match(schedule,/last_primary_report_ms/);
  assert.match(schedule,/authority_query/);
  assert.match(schedule,/AuthorityQuery/);
  assert.match(schedule,/AuthorityDecision/);
  assert.match(backend,/ops_authority/);
  const lib=readFileSync("src-tauri/src/lib.rs","utf8");
  assert.match(lib,/prism_ops_authority/);
  assert.match(lib,/mgr\.ops_authority\(&query\)/);
  assert.match(backend,/prism-ops-takeover-probes/);
  assert.match(backend,/collect_probe_batches/);
  assert.match(backend,/apply_probe_batch/);
  assert.match(backend,/archive_probe_batches/);
  assert.match(backend,/probe_batches_done|probeBatchesDone/);
  assert.match(backend,/ProbeReportLine/);
  assert.match(backend,/primaryProbeStreak/);
  assert.doesNotMatch(backend,/rejected_lines\.push\(line/);
  assert.match(backend,/channel_generations/);
  assert.match(backend,/channel_evidence/);
  assert.match(backend,/channel_generations_stamp/);
  assert.match(panel,/takeover/);
  // Per-platform task split: opt-in flag, platform-scoped tasks/receipts,
  // takeover filtering and coverage merge. Legacy whole-store path intact.
  assert.match(schedule,/platform_task_id/);
  assert.match(schedule,/validate_platform_receipt/);
  assert.match(schedule,/store_platform_task_prompt/);
  assert.match(schedule,/store_platform_bootstrap_prompt/);
  assert.match(backend,/split_platform_tasks/);
  assert.match(backend,/splitPlatformTasks/);
  assert.match(backend,/PRISM_OPS_SPLIT_PLATFORM/);
  assert.match(backend,/store_covered_for_day/);
  assert.match(backend,/store_recently_validated/);
  assert.match(backend,/expected_channels: 1/);
  // Same-day catch-up for special windows missed during sleep/startup.
  assert.match(schedule,/missed_special_windows/);
  assert.match(schedule,/plan_window_at/);
  assert.match(backend,/missed_special_windows/);
  assert.match(backend,/plan_window_at/);
  // Recovery contract: per-key validated evidence with source + freshness.
  assert.match(backend,/primaryEvidenceMs/);
  assert.match(backend,/primaryEvidenceTaskId/);
  assert.match(backend,/primaryEvidenceFresh/);
  assert.match(backend,/takeover_evidence_detail/);
  assert.match(backend,/evidence_fresh/);
  // 1230A: per-channel gap classification readback for mainline verification.
  assert.match(backend,/latest_channel_gap/);
  assert.match(backend,/channelGapOmission/);
  assert.match(backend,/channelGapTaskId/);
  assert.match(backend,/channelGapAtMs/);
  assert.match(backend,/task_id: task.id.clone/);
  // 0948A: automatic handback closed loop at the formal tick entry.
  assert.match(backend,/takeover_tick/);
  assert.match(backend,/ensure_recovery_probes/);
  assert.match(backend,/advance_takeover_handover/);
  assert.match(backend,/probe_only/);
  assert.match(backend,/store_recovery_probe_prompt/);
  assert.match(backend,/standbyStopRequestedMs/);
  assert.match(backend,/standbyStopConfirmedMs/);
  assert.match(backend,/handoverDeadlineMs/);
  assert.match(backend,/standby_stopped/);
  assert.match(backend,/reclaim_primary/);
  assert.match(backend,/request_standby_stop/);
  assert.match(schedule,/reclaim_primary/);
  assert.match(schedule,/handover_ready/);
  assert.match(schedule,/request_standby_stop/);
  assert.match(schedule,/HANDOVER_DEADLINE_MS/);
  // 1046A: resource deferral is a distinct judgment — held-reports keep
  // single ownership, never a standby flap; dispatch defers per key.
  assert.match(backend,/resource_held/);
  assert.match(backend,/primaryResourceHeldMs/);
  assert.match(backend,/primaryResourceDeferred/);
  assert.match(backend,/资源暂缓/);
  assert.match(schedule,/resource_deferred/);
  assert.match(schedule,/primary_resource_hold_fresh/);
  assert.match(schedule,/primary_resource_held_ms/);
  // 1056A: entry-level concurrency guard — tick reentry is refused, all
  // actions serialize on the session inner lock; same-key double dispatch
  // is impossible by task-id + sent-status bookkeeping.
  assert.match(backend,/OPS_TICK_LOCK/);
  assert.match(backend,/try_lock/);
  assert.match(backend,/上一轮六店巡检调度仍在处理/);
  // 1116A/1123A: cross-process exclusion — OS advisory lock (try_lock)
  // covers load→mutate→save incl. dispatch awaits; kernel releases on
  // process death so liveness is never inferred from file age/content;
  // single persistent lock file, nothing archived or deleted; the
  // authority query stays lock-free read-only.
  assert.match(backend,/prism-ops-schedule\.lock/);
  assert.match(backend,/TryLockError::WouldBlock/);
  assert.match(backend,/OpsStateLock/);
  // 1133A: send-boundary clearance re-binds task+executor+channel+lease+
  // handover state before anything is marked sent; probe bypass also
  // requires a live standby lease.
  assert.match(backend,/dispatch_clearance/);
  assert.match(backend,/派发前复核拦截/);
  assert.match(backend,/lease_ok\(&takeover_record\(record\), now\)/);
  // 1210A: takeover evidence requires a native platform-update timestamp —
  // 未知 dates book as business data but never count as recovery proof.
  assert.match(schedule,/evidence_receipt_platforms/);
  assert.match(backend,/evidence_receipt_platforms/);
  assert.match(schedule,/store_recovery_probe_prompt/);
});
