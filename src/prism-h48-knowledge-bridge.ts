// H48 主线集成桥接层: 把 H48-C 执行循环的知识事件接入 H48-D 知识服务。
// 职责仅限字段适配与显式失败透传——不吞错、不伪造成功、不写群消息。
// D 的 fail-closed 语义完整保留: 飞书写入失败时返回 needs-check/quarantined,
// 由 C 的 outbox 机制排队重试(C 侧既有设计)。

import type { H48KnowledgeSink, H48KnowledgeExecutionEvent } from "./prism-h48-loop";

export interface BridgeDeps {
  service: {
    ingestExecutionEvent(input: unknown): Promise<unknown>;
    registerKnowledge?(input: unknown): Promise<unknown>;
  };
  now?: () => number;
}

/** 把 C 的 H48KnowledgeExecutionEvent 适配为 D 的 ExecutionEventInput。
 *  两结构本已逐字对齐(契约核验于 H48-执行与验收.md),此处只做显式映射与缺省补齐,
 *  任何未来 drift 会在类型层显式暴露而不是静默吞掉。 */
export function adaptExecutionEvent(ev: H48KnowledgeExecutionEvent) {
  return {
    eventId: ev.eventId,
    task: {
      decisionId: ev.task.decisionId,
      taskId: ev.task.taskId,
      version: ev.task.version,
      operationId: ev.task.operationId,
      sourceEventId: ev.task.sourceEventId,
    },
    kind: ev.kind,
    occurredAt: ev.occurredAt,
    actor: {
      seat: ev.actor.seat,
      accountAlias: ev.actor.accountAlias,
      identity: {
        verified: ev.actor.identity.verified,
        verifier: ev.actor.identity.verifier,
        subjectId: ev.actor.identity.subjectId,
        verifiedAt: ev.actor.identity.verifiedAt,
        expiresAt: ev.actor.identity.expiresAt,
      },
    },
    scope: {
      projectIds: ev.scope.projectIds,
      storeIds: ev.scope.storeIds,
      channels: ev.scope.channels,
      seats: ev.scope.seats,
    },
    payload: ev.payload,
    sourceRefs: (ev.sourceRefs ?? []).map((r) => ({
      type: r.type,
      id: r.id,
      url: r.url,
      version: r.version,
      label: r.label,
      businessTime: r.businessTime,
    })),
    expectedRevision: ev.expectedRevision,
  };
}

export function createH48KnowledgeSink(deps: BridgeDeps): H48KnowledgeSink {
  return {
    async ingestExecutionEvent(event: H48KnowledgeExecutionEvent) {
      // 不做本地假成功: D 返回什么就透传什么; 异常显式上抛由 C outbox 记录 lastError。
      const adapted = adaptExecutionEvent(event);
      return await deps.service.ingestExecutionEvent(adapted);
    },
    registerKnowledge: deps.service.registerKnowledge
      ? async (input: unknown) => await deps.service.registerKnowledge!(input)
      : undefined,
  };
}
