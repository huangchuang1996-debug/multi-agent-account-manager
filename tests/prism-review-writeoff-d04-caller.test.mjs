import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { draftReviewReply, writeoffBusinessObject } from "../src/prism-review-writeoff.ts";

test("D04 调用路径：evaluate_review_reply_batch → draft_review_with_platform_template；reconcile/adapter → writeoff", () => {
  const rust = readFileSync(new URL("../src-tauri/src/review_reply_policy.rs", import.meta.url), "utf8");
  const adapter = readFileSync(new URL("../src/prism-review-terminal-adapter.ts", import.meta.url), "utf8");
  assert.match(rust, /draft_review_with_platform_template\(/);
  assert.match(rust, /writeoff_review_business_object\(/);
  assert.match(rust, /code: "missing_id"/);
  assert.match(rust, /code: "unknown_submit"/);
  assert.match(rust, /code: "template_missing"/);
  assert.match(adapter, /from "\.\/prism-review-writeoff\.js"/);
  assert.match(adapter, /writeoffBusinessObject\(/);
  assert.match(adapter, /draftReviewReply\(/);
});

test("D04 正例：生产拟稿优先平台模板，核销绑定业务对象", () => {
  const draft = draftReviewReply({
    reviewId: "rv-1",
    platform: "抖音来客",
    templates: [
      { id: "f", source: "fallback", body: "兜底", platform: "抖音来客" },
      { id: "p", source: "platform", body: "平台模板", platform: "抖音来客" },
    ],
  });
  assert.equal(draft.branch, "draft");
  assert.equal(draft.source, "platform");
  assert.equal(writeoffBusinessObject({ kind: "birthday_coupon", objectId: "c-1" }).branch, "writeoff");
});

test("D04 反例：缺 ID、未知提交、空模板互不混用且不提交", () => {
  assert.equal(draftReviewReply({ platform: "抖音来客", templates: [] }).branch, "missing_id");
  assert.equal(draftReviewReply({ reviewId: "rv", platform: "抖音来客", templates: [], submitState: "unknown" }).branch, "unknown_submit");
  assert.equal(draftReviewReply({ reviewId: "rv", platform: "抖音来客", templates: [] }).branch, "template_missing");
  assert.equal(writeoffBusinessObject({ kind: "product_rectify" }).branch, "missing_id");
  assert.equal(writeoffBusinessObject({ kind: "unresolved_review", objectId: "rv", submitState: "unknown" }).branch, "unknown_submit");
});
