/**
 * A00-R4-1224 退修项2:01 邮件协作生产管线——阶段区分/附件/失败重试/回读的机械化接线层。
 * main.ts UI 层全部经本模块进出台账,杜绝「返回即标 sent、catch 仅通知」的粗化:
 * - 提交 01(submitted)≠邮箱确认发送(sent_confirmed)≠回件(replied)——回执文本机械分类;
 * - 回件媒体(原图)必须携带 hash 证据才入账,无证据不伪造附件事实;
 * - 提交失败 markMailOrderSendFailed 入册,重试成功保留失败历史;
 * - 超时/异常按未知处理——不冒充发送成功。
 */
import {
  attachMailOrderImage,
  markMailOrderSendFailed,
  markMailOrderSent,
  markMailOrderSentConfirmed,
  matchMailReceipt,
  upsertMailOrder,
  type MailLedger,
} from "./prism-mail-ledger";

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 发送确认语义关键词——01 回执明确邮件已发出。 */
const CONFIRM_PATTERN = /已发送|已寄出|发信完成|发送成功|已投递|已发出|邮件已发/;
/** A00-R4-1224-0142:否定/疑问/中间态标记——出现即不得按强证据推进。
 * 「尚未发送」含确认词但语义为未发;「是否已发送?」为疑问非确认;
 * 「没有证据证明已发送」为否定;「暂未收到回复」为中间态——全部不推进。 */
const NEGATION_PATTERN = /尚未|暂未|还没有|仍未|未能|没有|无证据|未发|未收到|不确定|不清楚|不知道/;
const QUESTION_PATTERN = /[?？]|吗\b|是否|能否|有没有/;
const PENDING_PATTERN = /等待确认|正在核实|核实中|处理中|排队|稍后|待确认|暂未|尚未/;

/**
 * 回执文本机械分类(强证据推进):
 * - confirmed:含订单号+确认语义+无否定/疑问/中间态标记——邮件确认已发出
 * - reply:含订单号+实质回件+无否定/疑问/中间态——对方事务性回复
 * - pending:中间态/否定/疑问——不推进,存证待核,绝不冒充进展
 * - none:不含订单号
 */
export function classifyMailReceiptText(text: string, orderId: string): "confirmed" | "reply" | "pending" | "none" {
  if (!text || !orderId || !text.includes(orderId)) return "none";
  if (NEGATION_PATTERN.test(text) || QUESTION_PATTERN.test(text) || PENDING_PATTERN.test(text)) return "pending";
  return CONFIRM_PATTERN.test(text) ? "confirmed" : "reply";
}

export type MailPipelineMessage = {
  id?: string;
  text: string;
  at?: number;
  media?: { contentSha256?: string | null; syncBlobSha256?: string | null; sizeBytes?: number | null }[];
};

export type MailScanResult = {
  ledger: MailLedger;
  matched: string[];
  confirmed: string[];
  attached: { orderId: string; hash: string }[];
  /** 无唯一指向的媒体——隔离待核,不入账不静默。 */
  pendingMedia: { hash: string; at: number; reason: string }[];
  /** 中间态回执(尚未/核实中/疑问/否定)——不推进但存证。 */
  pending: string[];
};

const RECEIPT_ID = /PRISM-(?:CHAT|ART)-[A-F0-9]{8}-[A-F0-9]{4}/g;

/**
 * 扫描会话消息:回执分类(确认/回件)+媒体附件机械化入账。
 * 附件仅当 media 携带 contentSha256/syncBlobSha256 证据时入账——无证据不伪造;
 * 附件 hash 与订单号双绑定由台账层强制。
 */
export function scanReceiptsWithAttachments(
  ledger: MailLedger,
  messages: MailPipelineMessage[],
  now: number,
): MailScanResult {
  let current = ledger;
  const matched: string[] = [];
  const confirmed: string[] = [];
  const attached: { orderId: string; hash: string }[] = [];
  const pendingMedia: { hash: string; at: number; reason: string }[] = [];
  const pending: string[] = [];
  const ordered = messages.slice().sort((x, y) => (x.at ?? 0) - (y.at ?? 0));
  // A00-R4-1224-0142:media 归属强证据化——唯一指向(同时间线仅一单)+紧随窗口(10分钟)。
  // 多单并存、跨日、跨会话(调用方分组隔离)的无单号图一律隔离待核,不靠时间邻近认领。
  const MEDIA_ATTRIBUTE_WINDOW_MS = 10 * 60 * 1000;
  let lastSeen: { orderId: string; at: number } | null = null;
  for (const message of ordered) {
    if (!message || typeof message.text !== "string") continue;
    const ids = message.text.match(RECEIPT_ID);
    if (!ids) {
      const mediaAt = typeof message.at === "number" ? message.at : now;
      // 唯一指向检查:preceding 单必须在窗口内,且该单是扫描时间线内唯一活跃单
      const uniqueOrderIds = new Set(
        ordered.flatMap((m) => (typeof m?.text === "string" ? m.text.match(RECEIPT_ID) ?? [] : [])),
      );
      const attributable =
        lastSeen &&
        mediaAt - lastSeen.at <= MEDIA_ATTRIBUTE_WINDOW_MS &&
        uniqueOrderIds.size === 1 &&
        uniqueOrderIds.has(lastSeen.orderId);
      for (const media of message.media ?? []) {
        const hash = clean(media?.contentSha256) || clean(media?.syncBlobSha256);
        if (!hash) continue;
        if (attributable && lastSeen) {
          const result = attachMailOrderImage(current, lastSeen.orderId, {
            direction: "in",
            hash,
            ...(typeof media.sizeBytes === "number" && Number.isFinite(media.sizeBytes) ? { byteSize: media.sizeBytes } : {}),
          }, now);
          current = result.ledger;
          if (result.outcome === "attached") attached.push({ orderId: lastSeen.orderId, hash });
        } else {
          pendingMedia.push({ hash, at: mediaAt, reason: "无唯一指向的图——隔离待核,不靠时间邻近认领" });
        }
      }
      continue;
    }
    lastSeen = { orderId: ids[ids.length - 1] ?? "", at: typeof message.at === "number" ? message.at : now };
    for (const orderId of new Set(ids)) {
      const kind = classifyMailReceiptText(message.text, orderId);
      if (kind === "pending") {
        if (!pending.includes(orderId)) pending.push(orderId);
      } else if (kind === "confirmed") {
        const before = current.orders.find((row) => row.id === orderId);
        const result = markMailOrderSentConfirmed(current, orderId, message.text, now);
        if (result.outcome === "confirmed" && before?.stage === "sent") confirmed.push(orderId);
        current = result.ledger;
      } else {
        const before = current.orders.find((row) => row.id === orderId);
        const result = matchMailReceipt(current, orderId, message.text, now);
        if (result.outcome === "replied" && before?.stage !== "replied") matched.push(orderId);
        current = result.ledger;
      }
      // 附件入账:仅采纳带 hash 证据的媒体——双向分列由调用方语义保证(会话内媒体为回件方向 in)
      for (const media of message.media ?? []) {
        const hash = clean(media?.contentSha256) || clean(media?.syncBlobSha256);
        if (!hash) continue;
        const result = attachMailOrderImage(current, orderId, {
          direction: "in",
          hash,
          ...(typeof media.sizeBytes === "number" && Number.isFinite(media.sizeBytes) ? { byteSize: media.sizeBytes } : {}),
        }, now);
        current = result.ledger;
        if (result.outcome === "attached") attached.push({ orderId, hash });
      }
    }
  }
  return { ledger: current, matched, confirmed, attached, pendingMedia, pending };
}

export type MailSubmitResult =
  | { outcome: "submitted"; ledger: MailLedger; snapshot?: unknown }
  | { outcome: "failed"; ledger: MailLedger; reason: string }
  | { outcome: "unknown"; ledger: MailLedger; reason: string };

/**
 * 提交协作单给 01 的机械化管线:invoke 提交→台账 upsert+sent;
 * 失败/异常 markMailOrderSendFailed 入册——失败事实不丢,重试成功历史保留。
 * invoke 即最外层 I/O 唯一接缝:隔离替身经同一形状验证全链。
 */
export async function submitMailOrderTo01(input: {
  ledger: MailLedger;
  order: { id: string; muse: string; dot: string; follow: boolean; brief: string };
  scope: { ownerKey: string; deviceId: string; uuid: string };
  content: string;
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  providerId: string;
  uuid: string;
  now: number;
}): Promise<MailSubmitResult> {
  const { order, scope } = input;
  let ledger = upsertMailOrder(input.ledger, {
    id: order.id,
    muse: order.muse,
    dot: order.dot,
    follow: order.follow,
    brief: order.brief,
    stage: "draft",
    createdAt: input.now,
    ...scope,
  }, input.now).ledger;
  try {
    const result = await input.invoke("send_direct_message", {
      providerId: input.providerId,
      uuid: input.uuid,
      content: input.content,
    });
    if (!result || typeof result !== "object") {
      ledger = markMailOrderSendFailed(ledger, order.id, "提交 01 返回异常形状——按未知入账不冒充已提交", input.now).ledger;
      return { outcome: "unknown", ledger, reason: "提交 01 返回异常形状" };
    }
    // A00-R4-1224-0142:明确拒绝不得记提交——ok===false 是确定失败事实
    const record = result as Record<string, unknown>;
    if (record.ok === false) {
      const reason = typeof record.error === "string" ? record.error : "01 明确拒绝(ok:false)";
      ledger = markMailOrderSendFailed(ledger, order.id, reason, input.now).ledger;
      return { outcome: "failed", ledger, reason };
    }
    ledger = markMailOrderSent(ledger, order.id, input.now).ledger;
    return { outcome: "submitted", ledger, snapshot: result };
  } catch (error) {
    // A00-R4-1224-0142:异常(超时/断线)无法区分 01 是否已收——按未知先查证,
    // 禁止自动重发(重发将重复派单);不得当确定失败。
    const reason = error instanceof Error ? error.message : String(error);
    ledger = markMailOrderSendFailed(ledger, order.id, `提交状态未知(先查证禁止自动重发):${reason}`, input.now).ledger;
    return { outcome: "unknown", ledger, reason };
  }
}
