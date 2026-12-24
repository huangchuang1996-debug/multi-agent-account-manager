/** 用户自提纯文字新问题。默认关闭；确认前不发送；不带入原对话。 */

export type OptInPreview = {
  available: boolean;
  targetModelId: string;
  modelLabel: string;
  modelName: string;
  providerLabel: string;
  serviceHost?: string;
  configFingerprint?: string;
  scope: string;
  reason?: string;
};

export type OptInView = {
  open: boolean;
  question: string;
  preview: OptInPreview | null;
  confirmVisible: boolean;
  answer: string;
  error: string;
  sending: boolean;
  finished: boolean;
};

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<any>;

export function renderOptInPanelHtml(view: {
  open: boolean;
  providerId: string;
  uuid: string;
  preview: OptInPreview | null;
  question: string;
  answer: string;
  error: string;
}): string {
  const esc = (value: string) => value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
  if (!view.open) {
    return `<div class="dr-optin" data-dr-optin="1" data-provider="${esc(view.providerId)}" data-uuid="${esc(view.uuid)}">
      <button type="button" class="btn" data-dr-optin-open="1">自提新问题（默认关闭）</button>
      ${view.error ? `<div class="dr-optin-error" role="alert">${esc(view.error)}</div>` : ""}
    </div>`;
  }
  const preview = view.preview;
  return `<div class="dr-optin is-open" data-dr-optin="1" data-provider="${esc(view.providerId)}" data-uuid="${esc(view.uuid)}">
    <div class="dr-optin-title">自提新问题</div>
    <p class="dr-optin-scope">只发送你此刻新写的纯文字。原对话、历史、任务、商户数据和附件都不会带入。</p>
    <textarea data-dr-optin-question="1" rows="3" placeholder="写下本次新问题">${esc(view.question)}</textarea>
    <div class="dr-optin-actions">
      <button type="button" class="btn" data-dr-optin-prepare="1">查看将发出的内容</button>
      <button type="button" class="btn" data-dr-optin-cancel="1">取消</button>
    </div>
    ${preview ? `<dl class="dr-optin-preview">
      <div><dt>目标模型</dt><dd>${esc(preview.modelLabel)} · ${esc(preview.modelName)}</dd></div>
      <div><dt>服务主机</dt><dd>${esc(preview.serviceHost || preview.providerLabel)}</dd></div>
      <div><dt>模型名</dt><dd>${esc(preview.modelName)}</dd></div>
      <div><dt>完整新问题</dt><dd data-dr-optin-full-question="1">${esc(view.question)}</dd></div>
      <div><dt>范围</dt><dd>${esc(preview.scope)}</dd></div>
    </dl>
    <button type="button" class="btn primary" data-dr-optin-confirm="1">确认发出本次新问题</button>` : ""}
    ${view.error ? `<div class="dr-optin-error" role="alert">${esc(view.error)}</div>` : ""}
    ${view.answer ? `<div class="dr-optin-answer" data-dr-optin-answer="1">${esc(view.answer)}</div>` : ""}
  </div>`;
}

export function createOptInController(opts: { invoke: Invoke; projectId: string }) {
  let open = false;
  let question = "";
  let preview: OptInPreview | null = null;
  let answer = "";
  let error = "";
  let sending = false;
  let finished = false;
  let requestId = "";

  return {
    view(): OptInView {
      return {
        open,
        question,
        preview,
        confirmVisible: Boolean(open && preview && !finished),
        answer,
        error,
        sending,
        finished,
      };
    },
    open() {
      open = true;
      error = "";
    },
    setQuestion(next: string) {
      question = next;
      preview = null;
      finished = false;
      answer = "";
      error = "";
    },
    async prepare() {
      error = "";
      answer = "";
      finished = false;
      const text = question.trim();
      if (!text) {
        error = "请先写下本次新问题";
        preview = null;
        return;
      }
      preview = await opts.invoke("muse_own_api_takeover_preview", { projectId: opts.projectId });
      if (!preview?.available) {
        error = preview?.reason || "当前没有可用的自有模型";
        preview = null;
      }
    },
    async confirm() {
      if (finished) {
        error = "重复提交未再次外传";
        return;
      }
      if (!preview || !question.trim()) {
        error = "请先查看将发出的内容并确认";
        return;
      }
      if (sending) {
        error = "重复提交未再次外传";
        return;
      }
      sending = true;
      requestId = `optin-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      try {
        const grant = await opts.invoke("muse_own_api_takeover_grant", {
          requestId,
          projectId: opts.projectId,
          content: question.trim(),
          targetModelId: preview.targetModelId,
          configFingerprint: preview.configFingerprint || "",
        });
        if (grant.action !== "consent-recorded") {
          finished = true;
          error = grant.reason || "未记录本次同意，未发送";
          return;
        }
        const result = await opts.invoke("muse_own_api_takeover_execute", {
          requestId,
          projectId: opts.projectId,
          content: question.trim(),
          targetModelId: preview.targetModelId,
          configFingerprint: preview.configFingerprint || "",
        });
        finished = true;
        if (result.action === "sent" && result.text) {
          answer = result.text;
          error = "";
        } else {
          answer = "";
          error = result.reason || "本次未完成，不重试";
        }
      } catch (err) {
        finished = true;
        answer = "";
        error = err instanceof Error ? err.message : "本次未完成，不重试";
      } finally {
        sending = false;
      }
    },
    async cancel() {
      if (requestId) {
        const result = await opts.invoke("muse_own_api_takeover_cancel", { requestId });
        error = result?.reason || "取消结果未返回";
      } else {
        error = "尚未提交，已关闭";
      }
      open = false;
      preview = null;
      finished = true;
      sending = false;
    },
  };
}

const sessions = new Map<string, ReturnType<typeof createOptInController>>();

function sessionFor(invoke: Invoke, projectId: string) {
  const existing = sessions.get(projectId);
  if (existing) return existing;
  const created = createOptInController({ invoke, projectId });
  sessions.set(projectId, created);
  return created;
}

export function currentOptInHtml(providerId: string, uuid: string): string {
  const projectId = `direct:${providerId}:${uuid}`;
  const ctl = sessions.get(projectId);
  const view = ctl?.view();
  return renderOptInPanelHtml({
    open: Boolean(view?.open),
    providerId,
    uuid,
    preview: view?.preview ?? null,
    question: view?.question ?? "",
    answer: view?.answer ?? "",
    error: view?.error ?? "",
  });
}

export function bindOptInPanel(
  root: ParentNode,
  opts: {
    invoke: Invoke;
    projectId: string;
    providerId: string;
    uuid: string;
    rerender: (html: string) => void;
  },
) {
  const host = root.querySelector<HTMLElement>("[data-dr-optin]");
  if (!host) return;
  const ctl = sessionFor(opts.invoke, opts.projectId);
  const paint = () => {
    opts.rerender(currentOptInHtml(opts.providerId, opts.uuid));
    bindOptInPanel(root, opts);
  };
  host.querySelector("[data-dr-optin-open]")?.addEventListener("click", () => {
    ctl.open();
    paint();
  });
  host.querySelector("[data-dr-optin-question]")?.addEventListener("input", (ev) => {
    ctl.setQuestion((ev.target as HTMLTextAreaElement).value);
  });
  host.querySelector("[data-dr-optin-prepare]")?.addEventListener("click", () => {
    const box = host.querySelector<HTMLTextAreaElement>("[data-dr-optin-question]");
    if (box) ctl.setQuestion(box.value);
    void ctl.prepare().then(paint);
  });
  host.querySelector("[data-dr-optin-confirm]")?.addEventListener("click", () => {
    void ctl.confirm().then(paint);
  });
  host.querySelector("[data-dr-optin-cancel]")?.addEventListener("click", () => {
    void ctl.cancel().then(paint);
  });
}
