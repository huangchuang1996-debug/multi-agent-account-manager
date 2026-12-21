// H50-L 门店交互恢复 · 商家网页只读定位与导航辅助(纯逻辑,不操作浏览器)。
// 输入为扩展 collectSnapshot/executeBrowserAction 同款快照({url,title,text,elements[]}),
// 输出为同一原生操控词表的动作({type:"navigate"|"click"|"press_key"|"wait"|"observe"}),
// 由宿主(席位/桥接循环)逐步喂快照调用 step()。只导航与只读定位:
// 不产出 type/select 等写入动作,不碰密码/Cookie/验证码,不绕过平台控制。
// 语义复用 prism-cloud-guard:normalizeMerchantName 商户全名核对、
// evaluateMerchantPicker 唯一匹配、nextCloudAction 弹窗分层思路。
// 硬性规则:外部应用唤起提示只允许点「取消」系;来客免费介绍只关不进;
// 协议/付费/条款一律 stop;商户须门店+分店唯一匹配并回读核对,错店立即停止。
import { normalizeMerchantName } from "./prism-cloud-guard";

// ── 快照形状:与 browser-extension content_bridge.collectSnapshot / cdp_engine 对齐 ──
export interface StorefrontElement {
  id?: string;
  tag?: string;
  type?: string;
  role?: string;
  text?: string;
  placeholder?: string;
  ariaLabel?: string;
  href?: string;
  value?: string;
  isPassword?: boolean;
  isSensitive?: boolean;
  rect?: number[];
}
export interface StorefrontSnapshot {
  url?: string;
  title?: string;
  text?: string;
  elements?: StorefrontElement[];
  scrollY?: number;
}

export interface StorefrontTarget {
  store: string;                    // 门店/品牌名(如「苏杭汇」「PARTYKING星悦里」)
  platform?: string;                // 抖音来客 / 美团经营宝 / 其他商家后台
  branch?: string;                  // 分店名(如「昆山首创奥特莱斯店」)——商户全名须同时命中
  reportUrls?: string[];            // 已授权报表直达地址,优先 navigate 直达
}

// 原生操控词表子集——与 executeBrowserAction/background.js 及 __diehaoBridge.performAction 一致。
export type StorefrontAction =
  | { type: "navigate"; url: string }
  | { type: "click"; elementId: string }
  | { type: "press_key"; key: string }
  | { type: "wait"; ms: number }
  | { type: "observe" };

export type StorefrontStatus =
  | "observe"                 // 继续观察(快照不足/页面未稳定)
  | "loading"                 // 加载中,等待
  | "loading_timeout"         // 加载超时——宿主应重试或人工接管
  | "ready"                   // 已定位到已授权报表页且商户核对通过
  | "merchant_verified"       // 商户已核对,可进入报表导航
  | "selecting_merchant"      // 已发出商户选择点击,等待回读核对
  | "navigating_report"       // 已发出报表直达 navigate
  | "external_prompt_cancel"  // 已对外部应用提示执行取消
  | "intro_dismiss"           // 已关闭来客免费介绍
  | "login_required"          // 需登录——交人工,不代输凭据
  | "permission_denied"       // 权限/协议未开——交人工
  | "verification_required"   // 验证码/人机验证——交人工,不绕过
  | "wrong_store"             // 回读商户与目标店不符——停止
  | "merchant_ambiguous"      // 商户候选不唯一——交人工
  | "merchant_unverified"     // 未读到商户全名/报表落地未确认——交人工
  | "manual_required"         // 需人工(取消钮缺失/点击无效)
  | "stopped"                 // 协议/付费/条款等未授权内容——停止
  | "step_limit";             // 超过最大步数——停止

export interface StorefrontDecision {
  status: StorefrontStatus;
  reason: string;
  action?: StorefrontAction;
  evidence?: { url?: string; merchant?: string; matchedElementId?: string };
}

export interface StorefrontNavigatorOptions {
  maxSteps?: number;          // 默认 40
  maxLoadingSteps?: number;   // 连续「加载中」快照上限,默认 8
  waitMs?: number;            // 加载等待毫秒,默认 1500(桥内上限 8000)
}

// ── 文案判定(虚构测试同源,不含真实凭据/真实数据) ──
const URL_LOGIN_RE = /\/(?:login|passport|signin|auth)(?:[/?#]|$)|login\.|passport\./i;
const LOGIN_TEXT_RE = /扫码登录|密码登录|登录后查看|请先登录|登录以继续|验证码登录/;
const CAPTCHA_RE = /验证码|滑块验证|人机验证|安全验证|请完成验证/;
const PERMISSION_RE = /无权限|权限不足|暂无权限|协议未开|报表权限|开通.*权限|403|forbidden/i;
const TERMS_RE = /服务协议|用户协议|隐私政策|付费|购买|支付|会员开通|自动续费|收费标准/;
// 外部应用唤起:系统级「打开 App/客户端」提示。
const EXTERNAL_APP_RE = /打开\s*(?:APP|App|app|客户端|应用)|在\s*(?:APP|App|app|客户端)\s*(?:中|内)\s*(?:查看|打开|继续|登录)|唤起\s*(?:APP|App|app|客户端)|下载\s*(?:APP|App|app)/;
const EXTERNAL_MODAL_RE = /是否|提示|将打开|即将|唤起/;
// 取消系文案——只允许这些,确认/前往/打开一律不点。
const CANCEL_LABEL_RE = /^(?:取\s*消|以后再说|稍后再说|暂不|下次再说|关闭|×|✕|✖|›|知道了|我知道了|跳过)$/;
const CONFIRM_LABEL_RE = /^(?:确\s*定|打开|前往|立即|允许|同意|开通|购买|支付|去登录|登录)/;
// 来客免费介绍/新手指引。
const INTRO_RE = /免费|新手|介绍|试用|体验|指引|上手/;
const INTRO_DISMISS_RE = /^(?:关\s*闭|跳\s*过|以后再说|我知道了|知道了|×|✕|✖|›|不再提醒|下次再说)$/;
// 商户名启发式:含「店」的短文本;通用界面词排除。
const MERCHANT_LIKE_RE = /店/;
const GENERIC_MERCHANT_RE = /切换|选择|搜索|全部|我的|管理|列表|名称|添加|新建|创建|门店(?!.*[（(])/;
const LOADING_TEXT_RE = /加载中|Loading|loading/;
// 商户全名形如「品牌(XX店)」的括注提取。
const MERCHANT_PAREN_RE = /[^\s，。；、,;()（）]{2,40}[（(][^()（）]{1,30}店[)）]/g;

function cleanText(value: unknown, max = 120): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}
// 商户文本命中:规范化后须同时含门店名;给了分店还须含分店名(全名核对,防「苏杭汇」误中「苏杭汇二店」)。
export function merchantTextMatches(text: string, target: StorefrontTarget): boolean {
  const hay = normalizeMerchantName(text);
  const store = normalizeMerchantName(target.store ?? "");
  if (!store || !hay.includes(store)) return false;
  const branch = target.branch ? normalizeMerchantName(target.branch) : "";
  if (branch && !hay.includes(branch)) return false;
  return true;
}
function elementText(el: StorefrontElement): string {
  return cleanText(el.text || el.ariaLabel || el.value || el.placeholder, 120);
}
function elementLabel(el: StorefrontElement): string {
  return cleanText([el.text, el.ariaLabel, el.placeholder, el.value].filter(Boolean).join(" "), 160);
}
function isPasswordish(el: StorefrontElement): boolean {
  return Boolean(el.isPassword) || (el.type || "").toLowerCase() === "password";
}
function clickable(el: StorefrontElement): boolean {
  const tag = (el.tag || "").toLowerCase();
  const role = (el.role || "").toLowerCase();
  return tag === "a" || tag === "button" || tag === "li" ||
    role === "button" || role === "link" || role === "option" ||
    role === "menuitem" || role === "tab" || role === "listitem";
}
// 取消/关闭系元素:排除密码/敏感域与确认系文案;取消语义优先于「知道了/跳过」类弱关闭。
function findDismissElement(elements: StorefrontElement[], re: RegExp): StorefrontElement | undefined {
  const hits = elements.filter(el => {
    if (!el.id || isPasswordish(el) || el.isSensitive) return false;
    const t = elementLabel(el);
    return Boolean(t) && re.test(t) && !CONFIRM_LABEL_RE.test(t);
  });
  const strong = hits.find(el => /取\s*消|以后再说|稍后|暂不|关闭|×|✕|✖|›/.test(elementLabel(el)));
  return strong ?? hits[0];
}
function hasConfirmOnly(elements: StorefrontElement[]): boolean {
  return elements.some(el => {
    const t = elementLabel(el);
    return Boolean(t) && CONFIRM_LABEL_RE.test(t) && !CANCEL_LABEL_RE.test(t);
  });
}
function merchantLikeText(text: string): boolean {
  const t = cleanText(text, 80);
  return Boolean(t) && t.length <= 60 && MERCHANT_LIKE_RE.test(t) && !GENERIC_MERCHANT_RE.test(t);
}
// 商户候选:可点元素中文本像门店全名(含「店」、非通用 UI 词、非敏感/密码域),按规范化文本去重。
function merchantCandidates(elements: StorefrontElement[], target: StorefrontTarget) {
  const out: { el: StorefrontElement; text: string; exact: boolean }[] = [];
  const seen = new Set<string>();
  for (const el of elements) {
    if (!el.id || isPasswordish(el) || el.isSensitive || !clickable(el)) continue;
    const text = elementText(el);
    if (!merchantLikeText(text)) continue;
    const key = normalizeMerchantName(text);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ el, text, exact: merchantTextMatches(text, target) });
  }
  return out;
}
// 页面可见商户名集合(含非可点文本位,用于回读核对与错店判定)。
function visibleMerchantNames(snapshot: StorefrontSnapshot): string[] {
  const names = new Map<string, string>();
  const push = (raw: unknown) => {
    const text = cleanText(raw, 80);
    if (!merchantLikeText(text)) return;
    const key = normalizeMerchantName(text);
    if (!names.has(key)) names.set(key, text);
  };
  for (const el of snapshot.elements ?? []) {
    if (isPasswordish(el) || el.isSensitive) continue;
    push(elementText(el));
  }
  for (const source of [snapshot.title, snapshot.text]) {
    for (const m of cleanText(source, 8000).matchAll(MERCHANT_PAREN_RE)) push(m[0]);
  }
  return [...names.values()];
}
// 该商户名是否由可点元素承载(商户选择器列表项)——区分「当前商户标识」与「列表候选」。
function merchantNameClickable(snap: StorefrontSnapshot, name: string): boolean {
  const key = normalizeMerchantName(name);
  return (snap.elements ?? []).some(el =>
    !isPasswordish(el) && !el.isSensitive && clickable(el) &&
    normalizeMerchantName(elementText(el)) === key);
}
function pageSignature(snapshot: StorefrontSnapshot): string {
  const els = snapshot.elements ?? [];
  return [snapshot.url ?? "", snapshot.title ?? "", els.length,
    els.slice(0, 12).map(el => el.id || elementText(el)).join("|")].join("~");
}
function looksLoading(snapshot: StorefrontSnapshot): boolean {
  const els = (snapshot.elements ?? []).filter(el => el.id && !isPasswordish(el));
  const text = cleanText(snapshot.text, 2000);
  // 无可交互元素=骨架/空白;有加载文案且元素稀少=仍在渲染。
  // 稀疏但有正文的页面不判加载(交由后续商户/报表判定)。
  if (els.length === 0) return true;
  if (LOADING_TEXT_RE.test(text) && els.length < 8) return true;
  return false;
}
function urlAllowedReport(url: string, target: StorefrontTarget): boolean {
  const list = target.reportUrls ?? [];
  if (!list.length) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  return list.some(raw => {
    try {
      const r = new URL(raw);
      return u.origin === r.origin && u.pathname === r.pathname;
    } catch { return false; }
  });
}
function firstReportUrl(target: StorefrontTarget): string | undefined {
  for (const raw of target.reportUrls ?? []) {
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
    } catch { /* skip invalid */ }
  }
  return undefined;
}

// 终态:返回后宿主应停止本会话;登录/权限/验证类为环境态,不置终态(人工处理后可继续喂快照)。
const HALT_STATUSES = new Set<StorefrontStatus>([
  "ready", "wrong_store", "merchant_ambiguous", "merchant_unverified",
  "manual_required", "stopped", "loading_timeout", "step_limit",
]);

export interface StorefrontNavigator {
  step(snapshot: StorefrontSnapshot | null | undefined): StorefrontDecision;
  state(): { phase: string; steps: number; merchant?: string; halted?: string };
}

export function createStorefrontNavigator(
  target: StorefrontTarget,
  options: StorefrontNavigatorOptions = {},
): StorefrontNavigator {
  const maxSteps = options.maxSteps ?? 40;
  const maxLoadingSteps = options.maxLoadingSteps ?? 8;
  const waitMs = Math.min(8000, Math.max(200, options.waitMs ?? 1500));
  const effective: StorefrontTarget = { ...target, store: cleanText(target.store, 80) };
  let phase: "init" | "awaiting_merchant" | "verified" = "init";
  let halted: StorefrontStatus | null = null;
  let steps = 0;
  let loadingStreak = 0;
  let idleStreak = 0;
  let lastSignature = "";
  let lastActionKey = "";
  let actionRepeat = 0;
  let verifiedMerchant = "";
  let reportNavigated = false;

  function decide(status: StorefrontStatus, reason: string, extra?: Partial<StorefrontDecision>): StorefrontDecision {
    steps++;
    if (HALT_STATUSES.has(status)) halted = status;
    return { status, reason, ...extra };
  }
  // 同一动作在页面签名未变时重复发出→视为无效,转人工,防死循环点击。
  function guardRepeat(key: string, status: StorefrontStatus, reason: string, extra?: Partial<StorefrontDecision>): StorefrontDecision {
    if (key && key === lastActionKey) {
      actionRepeat++;
      if (actionRepeat >= 2) {
        return decide("manual_required", "同一页面重复动作无效,请人工核对", { evidence: extra?.evidence });
      }
    } else {
      lastActionKey = key;
      actionRepeat = 0;
    }
    return decide(status, reason, extra);
  }

  function step(snapshot: StorefrontSnapshot | null | undefined): StorefrontDecision {
    if (halted) {
      return { status: halted, reason: "会话已停止,如需继续请新建导航会话", evidence: { url: cleanText(snapshot?.url, 300) } };
    }
    if (steps >= maxSteps) {
      return decide("step_limit", `超过 ${maxSteps} 步未完成定位,停止`);
    }
    if (!snapshot || typeof snapshot !== "object") {
      return decide("observe", "快照缺失", { action: { type: "observe" } });
    }
    const url = cleanText(snapshot.url, 300);
    const title = cleanText(snapshot.title, 160);
    const text = cleanText(snapshot.text, 6000);
    const elements = (snapshot.elements ?? []).filter(el => el && typeof el === "object");
    const hay = `${title}\n${text}\n${elements.map(elementLabel).join("\n")}`.slice(0, 12000);
    const snap: StorefrontSnapshot = { ...snapshot, elements };
    const signature = pageSignature(snap);
    idleStreak = signature === lastSignature ? idleStreak + 1 : 0;
    lastSignature = signature;
    const evidence = { url, merchant: verifiedMerchant || undefined };

    // 1) 系统外部应用提示:只允许取消系;确认/打开一律不点;模态提示无取消钮→人工。
    //    页面正文仅提及「下载App/在App查看」的普通内容不拦截。
    if (EXTERNAL_APP_RE.test(hay)) {
      const cancel = findDismissElement(elements, CANCEL_LABEL_RE);
      const confirmOnly = hasConfirmOnly(elements) && EXTERNAL_MODAL_RE.test(hay);
      if (cancel?.id) {
        return guardRepeat(`cancel:${cancel.id}:${signature}`, "external_prompt_cancel",
          "检测到外部应用唤起提示,仅执行取消",
          { action: { type: "click", elementId: cancel.id }, evidence });
      }
      if (confirmOnly) {
        return decide("manual_required", "外部应用提示无取消钮,不确认不绕过", { evidence });
      }
      // 无取消也无确认钮:按普通页面继续,不因 banner 阻断流程。
    }

    // 2) 来客免费介绍/新手指引:有关闭系按钮才认定为可关弹层;含协议/付费条款→停止。
    if (INTRO_RE.test(hay)) {
      const dismiss = findDismissElement(elements, INTRO_DISMISS_RE);
      if (dismiss?.id) {
        if (TERMS_RE.test(hay)) {
          return decide("stopped", "弹层含协议/付费条款,未授权不处理", { evidence });
        }
        return guardRepeat(`intro:${dismiss.id}:${signature}`, "intro_dismiss",
          "检测到免费介绍/指引弹层,执行关闭",
          { action: { type: "click", elementId: dismiss.id }, evidence });
      }
    }

    // 3) 验证码/人机验证 → 交人工,不绕过。
    if (CAPTCHA_RE.test(hay)) {
      return decide("verification_required", "页面要求验证码/人机验证,交人工", { evidence });
    }

    // 4) 登录态:密码框/登录路由/明确登录提示 → 不代输凭据。
    const hasPassword = elements.some(isPasswordish);
    if (hasPassword || URL_LOGIN_RE.test(url) || LOGIN_TEXT_RE.test(hay)) {
      return decide("login_required", "页面要求登录,交人工完成", { evidence });
    }

    // 5) 权限/协议未开。
    if (PERMISSION_RE.test(hay)) {
      return decide("permission_denied", "报表权限或协议未开通,交人工", { evidence });
    }

    // 6) 加载判定。
    if (looksLoading(snap)) {
      loadingStreak++;
      if (loadingStreak >= maxLoadingSteps) {
        return decide("loading_timeout", `连续 ${loadingStreak} 次仍在加载,判定加载超时`, { evidence });
      }
      return decide("loading", "页面仍在加载", { action: { type: "wait", ms: waitMs }, evidence });
    }
    loadingStreak = 0;

    // 7) 商户核对与选择。
    const names = visibleMerchantNames(snap);
    const matchedNames = names.filter(n => merchantTextMatches(n, effective));
    const otherNames = names.filter(n => !merchantTextMatches(n, effective));

    if (phase === "verified") {
      // 回读漂移防护:核对后唯一可见商户被换成他店→硬停止。
      if (names.length === 1 && matchedNames.length === 0) {
        return decide("wrong_store", `当前商户「${names[0]}」与目标店不符,停止`, { evidence: { ...evidence, merchant: names[0] } });
      }
    } else if (phase === "awaiting_merchant") {
      // 已点选商户,等待落地回读:唯一商户名命中→核对通过;唯一他店名→错店停止。
      if (names.length === 1) {
        if (matchedNames.length === 1) {
          phase = "verified";
          verifiedMerchant = matchedNames[0];
        } else if (merchantNameClickable(snap, names[0])) {
          return decide("merchant_unverified", `落地页商户「${names[0]}」仍是可点列表项,未确认进入,交人工核对`, { evidence: { ...evidence, merchant: names[0] } });
        } else {
          return decide("wrong_store", `落地商户「${names[0]}」与目标店不符,停止`, { evidence: { ...evidence, merchant: names[0] } });
        }
      } else if (matchedNames.length && !otherNames.length) {
        phase = "verified";
        verifiedMerchant = matchedNames[0];
      } else if (otherNames.length && !matchedNames.length) {
        return decide("wrong_store", `落地商户「${otherNames[0]}」与目标店不符,停止`, { evidence: { ...evidence, merchant: otherNames[0] } });
      } else {
        // 多店列表仍在或商户名未出:有界等待,超限交人工。
        if (idleStreak >= maxLoadingSteps) {
          return decide("merchant_unverified", "多次观察未读到唯一商户全名,交人工核对", { evidence });
        }
        return decide("observe", "等待商户回读/列表收敛", { action: { type: "wait", ms: waitMs }, evidence });
      }
    } else {
      // init:先走商户选择器——可点候选须门店+分店唯一命中。
      const cands = merchantCandidates(elements, effective);
      const exact = cands.filter(c => c.exact);
      if (exact.length === 1) {
        phase = "awaiting_merchant";
        return guardRepeat(`pick:${exact[0].el.id}:${signature}`, "selecting_merchant",
          `商户唯一匹配「${exact[0].text}」,执行选择并待回读核对`,
          { action: { type: "click", elementId: exact[0].el.id! }, evidence: { ...evidence, matchedElementId: exact[0].el.id } });
      }
      if (exact.length > 1) {
        return decide("merchant_ambiguous", "商户候选不唯一,交人工选择", { evidence });
      }
      // 无可点精确候选:退回可见商户名核对(已在店内/错店/列表无目标)。
      if (names.length === 1) {
        if (matchedNames.length === 1) {
          // 能走到这里说明该商户名无可点承载 → 是当前商户标识,直接核对通过。
          phase = "verified";
          verifiedMerchant = matchedNames[0];
        } else if (merchantNameClickable(snap, names[0])) {
          return decide("merchant_unverified", `商户列表未见目标店唯一全名,交人工核对`, { evidence: { ...evidence, merchant: names[0] } });
        } else {
          return decide("wrong_store", `当前商户「${names[0]}」与目标店不符,停止`, { evidence: { ...evidence, merchant: names[0] } });
        }
      } else if (names.length > 1) {
        return decide(cands.length > 0 ? "merchant_unverified" : "merchant_ambiguous",
          cands.length > 0 ? "商户列表无目标店唯一全名(分店名须同时命中)" : "页面出现多个商户名,归属不明,交人工",
          { evidence });
      } else {
        // 无商户名可读:页面可能尚未渲染商户区,继续观察。
        if (idleStreak >= maxLoadingSteps) {
          return decide("merchant_unverified", "多次观察未读到商户名,交人工核对", { evidence });
        }
        return decide("observe", "未读到商户信息,继续观察", { action: { type: "wait", ms: waitMs }, evidence });
      }
    }

    // 8) 商户已核对 → 优先直达已授权报表;已在报表页→ready。
    const direct = firstReportUrl(effective);
    if (direct && !reportNavigated && !urlAllowedReport(url, effective)) {
      reportNavigated = true;
      return decide("navigating_report", "商户已核对,直达已授权报表页",
        { action: { type: "navigate", url: direct }, evidence: { ...evidence, merchant: verifiedMerchant } });
    }
    if (direct && urlAllowedReport(url, effective)) {
      return decide("ready", "已在已授权报表页且商户核对通过",
        { evidence: { ...evidence, merchant: verifiedMerchant } });
    }
    if (!direct) {
      return decide("ready", "商户核对通过;未配置报表直达地址,由宿主继续只读读取",
        { evidence: { ...evidence, merchant: verifiedMerchant } });
    }
    // 直达已发但落地页仍不在报表地址:观察确认,不循环导航。
    if (idleStreak >= 2) {
      return decide("merchant_unverified", "报表直达后落地页未确认,交人工核对", { evidence });
    }
    return decide("observe", "等待报表页加载", { action: { type: "wait", ms: waitMs }, evidence });
  }

  return {
    step,
    state: () => ({ phase, steps, merchant: verifiedMerchant || undefined, halted: halted ?? undefined }),
  };
}

// 单次无状态分类(供宿主预检/展示):只判定不产动作序列。
export function classifyStorefrontPage(snapshot: StorefrontSnapshot | null | undefined, target?: StorefrontTarget) {
  const nav = createStorefrontNavigator(target ?? { store: "" });
  const d = nav.step(snapshot);
  return { status: d.status, reason: d.reason, url: cleanText(snapshot?.url, 300) };
}

// 供宿主/测试断言:本模块只允许导航类与取消/关闭类点击,绝不产出写入动作。
export function isStorefrontActionAllowed(action: StorefrontAction | undefined): boolean {
  if (!action) return true;
  return action.type === "navigate" || action.type === "wait" || action.type === "observe" ||
    action.type === "press_key" ||
    (action.type === "click" && typeof action.elementId === "string" && action.elementId.length > 0);
}
