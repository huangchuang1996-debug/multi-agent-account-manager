/** Muse 故障后的自有模型转交：默认关闭，必须有本次明确同意。禁止自动改道。 */

export type MuseFailureKind = "account-auth" | "line-down" | "other";

export type TakeoverRequest = {
  requestId: string;
  actorId: string;
  projectId: string;
  content: string;
  targetModelId: string;
  configuredModelIds: string[];
  accountAuthorized: boolean;
  textOnly: boolean;
  hasAttachments: boolean;
  businessWrite: boolean;
  backgroundMessage: boolean;
  merchantData: boolean;
  taskForward: boolean;
  museRecovered?: boolean;
  admin?: boolean;
  userSelectedModelId?: string | null;
};

export type ConsentGrant = {
  requestId: string;
  actorId: string;
  projectId: string;
  content: string;
  targetModelId: string;
};

export type TakeoverResult = {
  action: "prompt" | "sent" | "block" | "use-muse";
  reason: string;
  autoSent: boolean;
  text?: string;
};

type RequestState = "pending" | "submitted" | "unconfirmed" | "sending" | "done" | "cancelled";

type LedgerRow = {
  request: TakeoverRequest;
  state: RequestState;
  recovered: boolean;
};

type Transport = {
  send: (payload: { requestId: string; targetModelId: string; content: string }) => Promise<{ text: string }>;
};

export function classifyMuseFailure(message: string): MuseFailureKind {
  const text = message.trim();
  if (
    text.includes("缺少 Muse 登录 Cookie")
    || text.includes("Muse 登录已过期")
    || text.includes("Muse 会话未登录")
    || text.includes("Muse 登录状态已失效")
  ) {
    return "account-auth";
  }
  if (text.includes("全线不可用") || text.includes("Muse 服务中断")) return "line-down";
  return "other";
}

function sameScope(grant: ConsentGrant, req: TakeoverRequest): boolean {
  return grant.requestId === req.requestId
    && grant.actorId === req.actorId
    && grant.projectId === req.projectId
    && grant.content === req.content
    && grant.targetModelId === req.targetModelId;
}

export function createTakeoverRuntime(transport: Transport) {
  const ledger = new Map<string, LedgerRow>();
  const consents = new Map<string, ConsentGrant>();
  let sends = 0;

  function row(requestId: string): LedgerRow | undefined {
    return ledger.get(requestId);
  }

  return {
    sendCount() {
      return sends;
    },
    beginRequest(req: TakeoverRequest) {
      ledger.set(req.requestId, { request: { ...req }, state: "pending", recovered: false });
    },
    markSubmitAttempted(requestId: string) {
      const current = row(requestId);
      if (current && current.state === "pending") current.state = "submitted";
    },
    markUnconfirmed(requestId: string) {
      const current = row(requestId);
      if (current && current.state !== "cancelled" && current.state !== "done") current.state = "unconfirmed";
    },
    markRecovered(requestId: string) {
      const current = row(requestId);
      if (current) current.recovered = true;
    },
    cancel(requestId: string) {
      const current = row(requestId);
      if (current && current.state !== "done") current.state = "cancelled";
      consents.delete(requestId);
    },
    grantConsent(grant: ConsentGrant) {
      consents.set(grant.requestId, { ...grant });
    },
    async handleMuseFailure(req: TakeoverRequest & { failureMessage: string }): Promise<TakeoverResult> {
      if (!row(req.requestId)) this.beginRequest(req);
      const current = row(req.requestId);
      if (current && (current.state === "submitted" || current.state === "sending")) {
        current.state = "unconfirmed";
      }
      const kind = classifyMuseFailure(req.failureMessage);
      return {
        action: "prompt",
        autoSent: false,
        reason: kind === "account-auth"
          ? "单账号登录异常，不能视为全线故障。原文未转交。如需自有模型，请另行明确发起新问题并完成本次同意。"
          : "Muse 本次未完成。原文未转交。如需自有模型，请另行明确发起新问题并完成本次同意。",
      };
    },
    async executeConsentedTakeover(req: TakeoverRequest): Promise<TakeoverResult> {
      const current = row(req.requestId);
      if (!current) {
        return { action: "block", autoSent: false, reason: "没有对应请求记录，未外传" };
      }
      if (current.state === "cancelled") {
        return { action: "block", autoSent: false, reason: "请求已取消，未外传" };
      }
      if (current.state === "done" || current.state === "sending") {
        return { action: "block", autoSent: false, reason: "重复提交未再次外传" };
      }
      if (current.state === "unconfirmed" || current.state === "submitted") {
        return { action: "block", autoSent: false, reason: "原请求结果未确认，不重试也不改道。请另行明确发起新问题" };
      }
      if (current.recovered || req.museRecovered) {
        return { action: "block", autoSent: false, reason: "恢复后不重放原请求" };
      }
      if (req.businessWrite || req.backgroundMessage || req.merchantData || req.taskForward) {
        return { action: "block", autoSent: false, reason: "任务、商户数据和后台消息不自动转交" };
      }
      if (!req.textOnly || req.hasAttachments) {
        return { action: "block", autoSent: false, reason: "附件与媒体不转交" };
      }
      if (!req.accountAuthorized) {
        return { action: "block", autoSent: false, reason: "无账号授权，未外传" };
      }
      const grant = consents.get(req.requestId);
      if (!grant || !sameScope(grant, req)) {
        return { action: "prompt", autoSent: false, reason: "缺少本次转交同意，或目标、内容、用户、项目已变更" };
      }
      if (!req.configuredModelIds.includes(req.targetModelId)) {
        return { action: "block", autoSent: false, reason: "目标模型未配置或已变更" };
      }
      current.state = "sending";
      try {
        const answer = await transport.send({
          requestId: req.requestId,
          targetModelId: req.targetModelId,
          content: req.content,
        });
        sends += 1;
        current.state = "done";
        consents.delete(req.requestId);
        return { action: "sent", autoSent: false, reason: "已按本次同意发送", text: answer.text };
      } catch {
        current.state = "unconfirmed";
        return { action: "block", autoSent: false, reason: "提交结果未确认，不重试" };
      }
    },
  };
}
