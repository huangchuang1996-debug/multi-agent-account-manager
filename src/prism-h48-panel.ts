// H48-C 八席闭环桌面消费面板：蜂巢实验室内的 V3 隔离样例。
// 演示 H47 路由信封如何被消费成真实执行传输调用；审批与传输均为虚构替身，
// 真实实现由 B 线和主线按契约注入。面板禁止投产，不触达真实席位、飞书或生产账号。

import {
  createH48ExecutionLoop,
  restoreH48ExecutionLoop,
  renderH48LoopBoard,
  type H47Envelope,
  type H48ApprovalRequest,
  type H48ConsumeResult,
  type H48DispatchRequest,
  type H48LoopSnapshot,
} from "./prism-h48-loop";
import { h48KnowledgeSink } from "./prism-h48-runtime";

interface H48PanelSession {
  loop: ReturnType<typeof createH48ExecutionLoop>;
  approvalCalls: H48ApprovalRequest[];
  transportCalls: H48DispatchRequest[];
  log: string[];
}

let h48Session: H48PanelSession | null = null;
const NOW = () => Date.now();
const STORAGE_KEY = "prism.h48LoopSnapshot";

function makeSession(restoredSnapshot?: H48LoopSnapshot): H48PanelSession {
  const approvalCalls: H48ApprovalRequest[] = [];
  const transportCalls: H48DispatchRequest[] = [];
  const deps = {
    now: NOW,
    knowledgeSink: h48KnowledgeSink(),
    approval: {
      async evaluate(req: H48ApprovalRequest) {
        approvalCalls.push(req);
        if (req.publish || /发布/.test(req.action)) {
          return {decision: "deny" as const, reason: "虚构审批替身：本次只批内部制作，未批发布"};
        }
        return {decision: "allow_once" as const, approvalId: `ap-demo-${approvalCalls.length}`};
      },
    },
    transport: {
      async dispatch(req: H48DispatchRequest) {
        transportCalls.push(req);
        return {accepted: true, receiptId: `tr-demo-${transportCalls.length}`};
      },
    },
  };
  const loop = restoredSnapshot
    ? restoreH48ExecutionLoop(restoredSnapshot, deps)
    : createH48ExecutionLoop(deps);
  return {loop, approvalCalls, transportCalls, log: []};
}

function readStoredSnapshot(): H48LoopSnapshot | undefined {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as H48LoopSnapshot;
    return parsed.schema === "h48-execution-loop-v1" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function persistSnapshot(s: H48PanelSession) {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, JSON.stringify(s.loop.snapshot()));
  } catch {
  }
}

function session(): H48PanelSession {
  if (!h48Session) h48Session = makeSession(readStoredSnapshot());
  return h48Session;
}

export function resetH48LoopPanel(options: {preserveStorage?: boolean} = {}) {
  h48Session = null;
  if (!options.preserveStorage) {
    try {
      if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_KEY);
    } catch {
    }
  }
}

export function h48PanelState() {
  const s = session();
  return {
    approvalCalls: s.approvalCalls,
    transportCalls: s.transportCalls,
    snapshot: s.loop.snapshot(),
  };
}

function envelopeBase(messageId: string, text: string): H47Envelope {
  return {
    schema: "h47-envelope-v1",
    messageId,
    chatType: "group",
    chatId: "oc_h48_lab",
    threadId: "omt_h48_lab",
    seats: ["02"],
    contextKey: "ctx-h48-demo",
    text,
    createTime: NOW(),
    nonSensitive: true,
  };
}

function demoApproveEnvelope(): H47Envelope {
  return {
    ...envelopeBase("om_h48_demo_approve", "拍板：虚构套餐短片只制作不发布，02核商品事实。"),
    loop: {
      action: "approve",
      decisionId: "D-H48-DEMO",
      version: "v1",
      title: "虚构套餐短片内部制作",
      approvedBy: "owner",
      commanderTerm: 1,
      scope: {
        analysisOnly: true,
        publish: false,
        store: "虚构店",
        accountAlias: "虚构抖音样例号",
        validUntilMs: NOW() + 3600000,
        maxActions: 1,
      },
      subtasks: [{
        subtaskId: "ST-02",
        seat: "02",
        action: "核商品事实",
        tool: "muse-read",
        resource: "虚构店商品页",
        deliverable: "商品事实摘要",
      }],
    },
  };
}

function eventEnvelope(action: string, messageId: string, fields: Record<string, unknown>): H47Envelope {
  return {
    ...envelopeBase(messageId, `虚构闭环事件 ${action}`),
    loop: {
      action,
      decisionId: "D-H48-DEMO",
      version: "v1",
      subtaskId: "ST-02",
      seat: "02",
      commanderTerm: 1,
      ...fields,
    } as H47Envelope["loop"],
  };
}

function denyEnvelope(): H47Envelope {
  return {
    ...envelopeBase("om_h48_demo_deny", "拍板：虚构发布动作"),
    loop: {
      action: "approve",
      decisionId: "D-H48-DENY",
      version: "v1",
      title: "虚构发布动作审批演示",
      approvedBy: "owner",
      commanderTerm: 1,
      scope: {analysisOnly: true, publish: false, maxActions: 1},
      subtasks: [{
        subtaskId: "ST-PUBLISH",
        seat: "02",
        action: "发布虚构短片",
        tool: "muse-write",
        resource: "虚构抖音样例号",
        deliverable: "发布结果",
      }],
    },
  };
}

const esc = (value: unknown) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

export function renderH48LoopPanel(): string {
  const s = session();
  const snap = s.loop.snapshot();
  return `<section class="h48-loop-panel" data-h48-loop-panel>
    <div class="hive-banner">⚠ H48 V3 隔离闭环 · 虚构样例 · 禁止投产 · 未注入真实外发</div>
    <p class="pr-muted">
      H47路由信封：消费 <code>h47-envelope-v1</code> 并保留 messageId/contextKey 证据；
      B审批契约适配：当前为<b>虚构审批替身</b>，真实判定由B线注入；
      执行传输：当前为<b>虚构传输替身</b>，真实派单由主线注入。群消息本身不等于席位执行。
    </p>
    <div class="hive-actions">
      <button class="pr-btn primary" data-h48-action="ingest" type="button">① 消费H47拍板样例</button>
      <button class="pr-btn" data-h48-action="duplicate" type="button">② 重放同一信封</button>
      <button class="pr-btn" data-h48-action="claim" type="button">③ 02领取</button>
      <button class="pr-btn" data-h48-action="deliver" type="button">④ 02交付原件</button>
      <button class="pr-btn" data-h48-action="readback" type="button">⑤ 原件回读</button>
      <button class="pr-btn" data-h48-action="review" type="button">⑥ 03异人复核</button>
      <button class="pr-btn" data-h48-action="retrospect" type="button">⑦ 复盘</button>
      <button class="pr-btn" data-h48-action="reproposal" type="button">⑧ 再提案</button>
      <button class="pr-btn" data-h48-action="deny" type="button">审批拒绝样例</button>
      <button class="pr-btn" data-h48-action="unclear" type="button">普通群消息样例</button>
      <button class="pr-btn" data-h48-action="failover" type="button">06独立通道接班样例</button>
    </div>
    <div class="hive-state">
      <h3>H48 八席闭环消费端</h3>
      <p>审批适配调用 ${s.approvalCalls.length} 次 · 执行传输调用 ${s.transportCalls.length} 次 · 未注入真实外发，全部虚构样例。</p>
      ${renderH48LoopBoard(snap)}
    </div>
    <details class="hive-log"><summary>H48消费日志（${s.log.length}）</summary>
      ${s.log.slice(-24).map((line) => `<div class="hv-logline">${esc(line)}</div>`).join("")}
    </details>
  </section>`;
}

export interface H48PanelCtx {
  notice?(msg: string): void;
  rerender(): void;
}

export function bindH48LoopPanel(ctx: H48PanelCtx) {
  const root = document.querySelector<HTMLElement>("[data-h48-loop-panel]");
  if (!root) return;
  const s = session();
  const say = (message: string) => {
    s.log.push(`${new Date().toISOString().slice(11, 19)} ${message}`);
    ctx.notice?.(message);
  };
  const report = (label: string, result: H48ConsumeResult) => {
    say(`${label}: ${result.status}${result.reason ? ` — ${result.reason}` : ""}`);
  };
  root.querySelectorAll<HTMLButtonElement>("[data-h48-action]").forEach((btn) => {
    btn.addEventListener("click", () => void (async () => {
      const action = btn.dataset.h48Action ?? "";
      try {
        if (action === "ingest") {
          report("H47拍板样例", await s.loop.consumeH47(demoApproveEnvelope()));
        } else if (action === "duplicate") {
          report("重放同一信封", await s.loop.consumeH47(demoApproveEnvelope()));
        } else if (action === "claim") {
          report("02领取", await s.loop.consumeH47(eventEnvelope("claim", "om_h48_demo_claim", {
            actorSeat: "02", evidenceRef: "claim-demo-1",
          })));
        } else if (action === "deliver") {
          report("02交付原件", await s.loop.consumeH47(eventEnvelope("deliver", "om_h48_demo_deliver", {
            actorSeat: "02", evidenceRef: "delivery-demo-1", artifactRef: "att-demo-1", receiptText: "虚构商品事实摘要：原价、规格、库存均已逐字核对。",
          })));
        } else if (action === "readback") {
          report("原件回读", await s.loop.consumeH47(eventEnvelope("readback", "om_h48_demo_readback", {
            actorSeat: "system", evidenceRef: "rb-demo-1", artifactRef: "att-demo-1", readbackText: "虚构商品事实摘要原件逐字回读一致。",
          })));
        } else if (action === "review") {
          report("03异人复核", await s.loop.consumeH47(eventEnvelope("review", "om_h48_demo_review", {
            actorSeat: "03", reviewerSeat: "03", verdict: "pass", note: "03独立复核：虚构交付与原件一致。",
          })));
        } else if (action === "retrospect") {
          report("复盘", await s.loop.consumeH47(eventEnvelope("retrospect", "om_h48_demo_retro", {
            actorSeat: "linlan", outcome: "虚构观察：首轮证据足够，但开头三秒仍需优化。", sampleSufficient: true,
          })));
        } else if (action === "reproposal") {
          report("再提案", await s.loop.consumeH47(eventEnvelope("reproposal", "om_h48_demo_reproposal", {
            actorSeat: "linlan", proposal: "下一轮只改开头三秒并继续内部制作。", newDecisionId: "D-H48-DEMO-2",
          })));
        } else if (action === "deny") {
          report("审批拒绝样例", await s.loop.consumeH47(denyEnvelope()));
        } else if (action === "unclear") {
          report("普通群消息样例", await s.loop.consumeH47(envelopeBase("om_h48_demo_unclear", "请02看一下今天虚构门店情况")));
        } else if (action === "failover") {
          report("06独立通道接班样例", await s.loop.signalCommanderFailover({
            atMs: NOW(), reason: "林岚模型明确不可用（虚构演示）", independentChannelVerified: true, channel: "06-independent-sidechat",
          }));
        }
      } catch (error) {
        say(`异常: ${error instanceof Error ? error.message : String(error)}`);
      }
      persistSnapshot(s);
      ctx.rerender();
    })());
  });
}
