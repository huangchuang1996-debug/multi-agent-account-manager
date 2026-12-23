// D04: 评价草稿优先平台模板；生日券、商品整改、未决评价按业务对象核销。
// 缺 ID、未知提交、模板为空各走独立分支。本模块不发起真实提交。

export type TemplateSource = "platform" | "fallback";

export type ReviewTemplate = {
  id: string;
  source: TemplateSource;
  body: string;
  platform: string;
};

export type DraftInput = {
  reviewId?: string;
  platform: string;
  templates: ReviewTemplate[];
  submitState?: "none" | "submitted" | "unknown";
};

export type DraftResult =
  | { branch: "missing_id"; submit: false; reason: string }
  | { branch: "unknown_submit"; submit: false; reason: string }
  | { branch: "template_missing"; submit: false; reason: string }
  | { branch: "already_submitted"; submit: false; reason: string }
  | { branch: "draft"; submit: false; templateId: string; source: TemplateSource; body: string };

export type WriteoffKind = "birthday_coupon" | "product_rectify" | "unresolved_review";

export type WriteoffInput = {
  kind: WriteoffKind;
  objectId?: string;
  submitState?: "none" | "submitted" | "unknown";
};

export type WriteoffResult =
  | { branch: "missing_id"; writeoff: false; reason: string }
  | { branch: "unknown_submit"; writeoff: false; reason: string }
  | { branch: "writeoff"; writeoff: true; kind: WriteoffKind; objectId: string };

export function selectDraftTemplate(templates: ReviewTemplate[], platform: string): ReviewTemplate | null {
  const usable = templates.filter((item) => item.platform === platform && item.body.trim());
  return usable.find((item) => item.source === "platform")
    ?? usable.find((item) => item.source === "fallback")
    ?? null;
}

export function draftReviewReply(input: DraftInput): DraftResult {
  if (!input.reviewId || !input.reviewId.trim()) {
    return { branch: "missing_id", submit: false, reason: "缺评价 ID，停止拟稿" };
  }
  if (input.submitState === "unknown") {
    return { branch: "unknown_submit", submit: false, reason: "提交结果未知，只回查不重发" };
  }
  if (input.submitState === "submitted") {
    return { branch: "already_submitted", submit: false, reason: "已提交，不重复发送" };
  }
  if (!input.templates.length || input.templates.every((item) => !item.body.trim())) {
    return { branch: "template_missing", submit: false, reason: "模板为空，停止拟稿" };
  }
  const template = selectDraftTemplate(input.templates, input.platform);
  if (!template) {
    return { branch: "template_missing", submit: false, reason: "没有可用平台模板或兜底话术" };
  }
  return {
    branch: "draft",
    submit: false,
    templateId: template.id,
    source: template.source,
    body: template.body.trim(),
  };
}

export function writeoffBusinessObject(input: WriteoffInput): WriteoffResult {
  if (!input.objectId || !input.objectId.trim()) {
    return { branch: "missing_id", writeoff: false, reason: `${input.kind} 缺业务对象 ID，不核销` };
  }
  if (input.submitState === "unknown") {
    return { branch: "unknown_submit", writeoff: false, reason: "提交结果未知，先回查，不核销" };
  }
  return {
    branch: "writeoff",
    writeoff: true,
    kind: input.kind,
    objectId: input.objectId.trim(),
  };
}

export function realSubmitDisabled(): true {
  return true;
}
