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

/**
 * 回执文本机械分类:
 * - confirmed:含订单号且含发送确认语义——邮件确认已发出
 * - reply:含订单号但无确认语义——按回件处理
 * - none:不含订单号
 */
export function classifyMailReceiptText(text: string, orderId: string): "confirmed" | "reply" | "none" {
  if (!text || !orderId || !text.includes(orderId)) return "none";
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
  const ordered = messages.slice().sort((x, y) => (x.at ?? 0) - (y.at ?? 0));
  // media-only 归属:01 出图常与确认文本分两条消息——图随文分离时,
  // 附件保守归属同一时间线最近 preceding 含单号消息的同单;无前置单号不捏造归属。
  let lastSeenOrderId = "";
  for (const message of ordered) {
    if (!message || typeof message.text !== "string") continue;
    const ids = message.text.match(RECEIPT_ID);
    if (!ids) {
      if (lastSeenOrderId) {
        for (const media of message.media ?? []) {
          const hash = clean(media?.contentSha256) || clean(media?.syncBlobSha256);
          if (!hash) continue;
          const result = attachMailOrderImage(current, lastSeenOrderId, {
            direction: "in",
            hash,
            ...(typeof media.sizeBytes === "number" && Number.isFinite(media.sizeBytes) ? { byteSize: media.sizeBytes } : {}),
          }, now);
          current = result.ledger;
          if (result.outcome === "attached") attached.push({ orderId: lastSeenOrderId, hash });
        }
      }
      continue;
    }
    lastSeenOrderId = ids[ids.length - 1] ?? lastSeenOrderId;
    for (const orderId of new Set(ids)) {
      const kind = classifyMailReceiptText(message.text, orderId);
      if (kind === "confirmed") {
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
  return { ledger: current, matched, confirmed, attached };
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
    ledger = markMailOrderSent(ledger, order.id, input.now).ledger;
    return { outcome: "submitted", ledger, snapshot: result };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    ledger = markMailOrderSendFailed(ledger, order.id, reason, input.now).ledger;
    return { outcome: "failed", ledger, reason };
  }
}
