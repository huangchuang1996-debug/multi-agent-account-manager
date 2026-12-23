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
  recordMailOrphanEvidence,
  recordMailRoundPending,
  roundForReceiptAt,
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
const NEGATION_PATTERN = /尚未|暂未|还没有|仍未|未能|没有|无证据|未发|未收到|不确定|不清楚|不知道|失败|无法发送|发不出/;
// A00-R4-1224-0238:中文「吗」无 ASCII 词边界——\b 对中文恒假,疑问漏判。
// 「吗」在中文事务文本几乎仅用于疑问句尾,直接匹配;句末问号独立覆盖。
const QUESTION_PATTERN = /[?？]|吗|是否|能否|有没有/;
// A00-R4-1224-0347:「请等待对方回复」「等待小鲸回信」「已提交给 01」均为流程中间态——
// 等待类语义与流程自述不得当回件证据;单号+明确回件+当前轮匹配共同决定状态,不能只靠关键词。
const PENDING_PATTERN = /等待确认|正在核实|核实中|处理中|排队|稍后|待确认|暂未|尚未|等一下|稍等|正在排版|排版中|正在整理|整理中|请等待|等待.{0,8}(回复|回信|处理|确认|反馈)|已提交给|已转发|转交中|催办中/;
/** A00-R4-1224-0238:明确回信证据——禁止「非确认且不在黑名单」一概当回件。
 * reply 必须有事務性回信语义证据;含单号但无任何证据的一律待核不推进。 */
// 0347:裸「回复/回信」动词不定式不可靠(「请等待对方回复」含回复二字但非回件)——
// 强形式才算:答复/查收/材料/结果/如下:冒号内容/已办已处理等完成时事务语义。
const REPLY_EVIDENCE_PATTERN = /答复|回信[了：:]|回复[了：:]|已办|已处理|处理完|材料|附件|请查收|查收|结果|反馈[了：:]|完成情况|已补充|说明如下|如下[:：]|内容如下|办理如下/;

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
  if (CONFIRM_PATTERN.test(text)) return "confirmed";
  // 0238:reply 须明确回信证据——仅单号/无事务语义一律待核,不一概当回件
  return REPLY_EVIDENCE_PATTERN.test(text) ? "reply" : "pending";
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
  const pendingCandidates: { orderId: string; receiptAt: number }[] = [];
  for (const message of ordered) {
    if (!message || typeof message.text !== "string") continue;
    const ids = message.text.match(RECEIPT_ID);
    if (!ids) {
      const mediaAt = typeof message.at === "number" ? message.at : now;
      // 0238:无关文本消息打断归属链——单号与图之间插入其他对话后,
      // 图的指向不再连续,不得靠残余 lastSeen 认领;media-only 消息本身不打断。
      const hasText = typeof message.text === "string" && message.text.trim().length > 0;
      const hasMedia = (message.media ?? []).length > 0;
      if (hasText && !hasMedia) lastSeen = null;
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
    const uniqueIds = [...new Set(ids)];
    lastSeen = { orderId: uniqueIds[uniqueIds.length - 1] ?? "", at: typeof message.at === "number" ? message.at : now };
    // 0238:一条消息提多单——图归属歧义,不得重复绑定;媒体一律隔离待核
    const multiOrderMessage = uniqueIds.length > 1;
    if (multiOrderMessage) {
      for (const media of message.media ?? []) {
        const hash = clean(media?.contentSha256) || clean(media?.syncBlobSha256);
        if (!hash) continue;
        pendingMedia.push({ hash, at: typeof message.at === "number" ? message.at : now, reason: "一条消息涉及多单——图归属歧义隔离待核,不得重复绑定" });
      }
    }
    for (const orderId of uniqueIds) {
      const kind = classifyMailReceiptText(message.text, orderId);
      if (kind === "pending") {
        // 0347:中间态轮内存证不推进;待核转已解决两遍语义——此处仅轮内存证+
        // 收集候选;扫描结束后按归属轮最终阶段判定(处理瞬时后续回件尚未入账)。
        const targetOrder = current.orders.find((row) => row.id === orderId);
        if (targetOrder) {
          const receiptAt = typeof message.at === "number" ? message.at : now;
          const recorded = recordMailRoundPending(current, orderId, message.text, now, receiptAt);
          current = recorded.ledger;
          if (!pendingCandidates.some((c) => c.orderId === orderId)) {
            pendingCandidates.push({ orderId, receiptAt });
          }
        } else {
          // 0347:未知编号的中间态同样是回执事实——孤儿存证,不报业务待核(无单可核)
          const orphaned = recordMailOrphanEvidence(current, orderId, message.text, now);
          current = orphaned.ledger;
        }
      } else if (kind === "confirmed") {
        const before = current.orders.find((row) => row.id === orderId);
        // 0347:传消息 at——确认按时间窗归属唯一轮次
        const result = markMailOrderSentConfirmed(current, orderId, message.text, now, typeof message.at === "number" ? message.at : undefined);
        if (result.outcome === "confirmed" && before?.stage === "sent") confirmed.push(orderId);
        current = result.ledger;
      } else {
        const before = current.orders.find((row) => row.id === orderId);
        const result = matchMailReceipt(current, orderId, message.text, now, typeof message.at === "number" ? message.at : undefined);
        if (result.outcome === "replied" && before?.stage !== "replied") matched.push(orderId);
        current = result.ledger;
      }
      // 附件入账:仅采纳带 hash 证据的媒体——双向分列由调用方语义保证(会话内媒体为回件方向 in)
      // 0238:多单歧义消息已整批隔离待核,此处跳过防重复绑定
      if (multiOrderMessage) continue;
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
  // 0347:待核转已解决终态判定——归属轮最终已 replied 的中间态不再报(已被后续回件解决)
  for (const candidate of pendingCandidates) {
    const order = current.orders.find((row) => row.id === candidate.orderId);
    if (!order) continue;
    const roundInfo = roundForReceiptAt(order, candidate.receiptAt);
    if (roundInfo.stage !== "replied" && !pending.includes(candidate.orderId)) {
      pending.push(candidate.orderId);
    }
  }
  return { ledger: current, matched, confirmed, attached, pendingMedia, pending };
}

/** A00-R4-1224-0347:mailModal 行过滤纯函数——列表/原图/台账归属统一的 UI 真相源。
 * main.ts 渲染必须调用本函数,不得自行实现过滤——「不要只测 ledger」:
 * 本函数即产品界面行决定逻辑,直接可测。 */
export type MailModalRowMedia = { contentSha256?: string | null; syncBlobSha256?: string | null };

/** 0451 项2:过滤后行——media 为逐件归属判定后的可渲染子集(保留原始附件全字段形状),绝非原始整行媒体。 */
export type MailModalFilteredRow<T, M extends MailModalRowMedia = MailModalRowMedia> = { message: T; media: M[] };

/** 0451 项2:逐件归属待核件——无摘要/异单/歧义媒体逐件存证,绝不混入单内渲染。 */
export type MailModalReviewItem = { hash: string; reason: string };

const MAIL_ORDER_ID_RE = /PRISM-(?:CHAT|ART)-[A-F0-9]{8}-[A-F0-9]{4}/g;

function mediaHashOf(m: MailModalRowMedia): string | null {
  return m.contentSha256 || m.syncBlobSha256 || null;
}

/**
 * A00-R4-1224-0451 项2:mailModal 行与媒体逐件归属——正文先行,逐件判定:
 * - 正文明确他单(含他单号且不含本单号):显式异单拒绝——哪怕配图属于本单,
 *   他单叙事行不得出现在本单(图另有归属行或待核);
 * - 正文多单同提:整行歧义不显示(原语义保持);
 * - 媒体逐件归属:归属本单才进渲染子集;无摘要(无 hash)一律不放行——
 *   「已绑定图+未核图」混排时只渲染已绑定件,未核件逐件进待核;
 * - 异单/歧义媒体:不渲染,逐件进待核区。
 */
export function filterMailModalRows<T extends { content: string; media?: M[] }, M extends MailModalRowMedia = MailModalRowMedia>(
  messages: T[],
  orderId: string,
  ownMediaHashes: ReadonlySet<string>,
  opts?: { requireAttribution?: boolean },
): { rows: MailModalFilteredRow<T, M>[]; reviewMedia: MailModalReviewItem[] } {
  const rows: MailModalFilteredRow<T, M>[] = [];
  const reviewMedia: MailModalReviewItem[] = [];
  const pushReview = (hash: string, reason: string) => {
    if (!reviewMedia.some((r) => r.hash === hash && r.reason === reason)) reviewMedia.push({ hash, reason });
  };
  for (const m of messages) {
    const allIds = m.content.match(MAIL_ORDER_ID_RE) ?? [];
    const idSet = new Set(allIds);
    const mentionsOwn = idSet.has(orderId) || (!idSet.size && m.content.includes(orderId));
    const mentionsOther = [...idSet].some((id) => id !== orderId);
    // 显式异单拒绝:正文叙事属于他单——整行不在本单显示,媒体逐件转待核存证
    if (mentionsOther && !mentionsOwn) {
      for (const x of m.media ?? []) {
        const h = mediaHashOf(x);
        if (h) pushReview(h, "异单正文行内媒体——显式拒绝在本单渲染");
        else pushReview("(无摘要)", "异单正文行内无摘要媒体——不放行");
      }
      continue;
    }
    // 多单同提:整行歧义不显示,媒体逐件待核
    if (idSet.size > 1) {
      for (const x of m.media ?? []) {
        const h = mediaHashOf(x);
        if (h) pushReview(h, "多单同提消息媒体——歧义不渲染");
        else pushReview("(无摘要)", "多单同提消息无摘要媒体——不放行");
      }
      continue;
    }
    const media = m.media ?? [];
    const hasMedia = media.length > 0;
    // 行资格(0451 迟到回信修正):输入已由调用方按派单块切分——块内 assistant 行
    // 语义上即本单会话回复;无单号纯文本行(迟到回信常态)必须放行,不得误伤。
    // 跨单防护由显式异单拒绝+多单歧义+媒体逐件归属承担,不靠无单号连坐。
    if (!hasMedia && !mentionsOwn && idSet.size > 0) continue;
    // 0553 项3 严格模式(跨 user 消息段):块外 assistant 行不再享有块语境归属——
    // 无单号纯文本行无任何归属证据,放行即闲聊混入,必须跳过;
    // 含本单号正文/归属媒体的行不受限——明确单号与台账归属即恢复证据。
    if (opts?.requireAttribution && !hasMedia && !mentionsOwn) continue;
    // 媒体逐件归属——归属本单才进渲染子集;无摘要/异单逐件剔除+待核
    const visible: M[] = [];
    let ownCount = 0;
    for (const x of media) {
      const h = mediaHashOf(x);
      if (!h) {
        pushReview("(无摘要)", "无摘要媒体不放行——须人工核对原会话");
        continue;
      }
      if (ownMediaHashes.has(h)) {
        visible.push(x);
        ownCount += 1;
      } else {
        pushReview(h, "媒体未归属本单——异单/未认领不渲染");
      }
    }
    if (hasMedia && !ownCount && !mentionsOwn) continue; // 媒体行无本单件且正文不含本单——整行不显示
    rows.push({ message: m, media: visible });
  }
  return { rows, reviewMedia };
}

/**
 * A00-R4-1224-0553 项3:mailModal 跨消息迟到回件恢复——派单锚点定位+分段归属。
 * 修前缺陷:调用方以首个 user 消息硬截断切块,用户在回件前另发消息即切断归属链,
 * 其后 assistant 明确写单号的迟到回件根本到不了过滤层——正文图片双丢。
 *
 * 归属语义:
 * - 锚点:最后一条「01 总控，邮件协作单 {orderId}。」user 派单指令——跟进重置锚点,跨轮去重;
 * - 首段(派单直接回复段):块语境归属,无单号纯文本放行(0451 语义保留);
 * - 后续段(user 另发消息之后):严格归属——恢复仅凭明确单号正文/台账归属媒体,
 *   无归属证据闲聊绝不放行(不靠放行所有无编号闲聊解决);
 * - 异单/歧义/逐件存证由 filterMailModalRows 全段统一承担,恢复不削弱既有防护。
 */
export function collectMailModalRows<T extends { role?: string; content: string; media?: M[] }, M extends MailModalRowMedia = MailModalRowMedia>(
  messages: T[],
  orderId: string,
  ownMediaHashes: ReadonlySet<string>,
): { rows: MailModalFilteredRow<T, M>[]; reviewMedia: MailModalReviewItem[] } {
  const dispatchPrefix = `01 总控，邮件协作单 ${orderId}。`;
  let anchorIdx = -1;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m.role === "user" && typeof m.content === "string" && m.content.startsWith(dispatchPrefix)) anchorIdx = i;
  }
  const empty = { rows: [] as MailModalFilteredRow<T, M>[], reviewMedia: [] as MailModalReviewItem[] };
  if (anchorIdx < 0) return empty;
  const tail = messages.slice(anchorIdx + 1);
  // 按 user 消息分段——首段块语境宽松,后续段严格归属
  const segments: { rows: T[]; strict: boolean }[] = [];
  let current: T[] = [];
  let seenUser = false;
  for (const m of tail) {
    if (m.role === "user") {
      if (current.length) segments.push({ rows: current, strict: seenUser });
      current = [];
      seenUser = true;
      continue;
    }
    if (m.role === "assistant") current.push(m);
  }
  if (current.length) segments.push({ rows: current, strict: seenUser });
  const rows: MailModalFilteredRow<T, M>[] = [];
  const reviewMedia: MailModalReviewItem[] = [];
  const pushReview = (hash: string, reason: string) => {
    if (!reviewMedia.some((r) => r.hash === hash && r.reason === reason)) reviewMedia.push({ hash, reason });
  };
  for (const seg of segments) {
    const filtered = filterMailModalRows<T, M>(seg.rows, orderId, ownMediaHashes, seg.strict ? { requireAttribution: true } : undefined);
    rows.push(...filtered.rows);
    for (const r of filtered.reviewMedia) pushReview(r.hash, r.reason);
  }
  return { rows, reviewMedia };
}

export type MailSubmitResult =
  | { outcome: "submitted"; ledger: MailLedger; snapshot?: unknown }
  | { outcome: "failed"; ledger: MailLedger; reason: string }
  | { outcome: "unknown"; ledger: MailLedger; reason: string }
  | { outcome: "conflict"; ledger: MailLedger; reason: string };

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
  // A00-R4-1224-0347:真冲突不能发送——同轮异内容 upsert 判冲突时必须止于台账,
  // 此前 outcome 被丢弃照样 invoke,冲突单实际发出,违背「禁静默覆盖」初衷。
  const upserted = upsertMailOrder(input.ledger, {
    id: order.id,
    muse: order.muse,
    dot: order.dot,
    follow: order.follow,
    brief: order.brief,
    stage: "draft",
    createdAt: input.now,
    ...scope,
  }, input.now);
  if (upserted.outcome === "conflict") {
    return { outcome: "conflict", ledger: upserted.ledger, reason: "同轮异内容真冲突——拒绝发送,防静默覆盖" };
  }
  let ledger = upserted.ledger;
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
