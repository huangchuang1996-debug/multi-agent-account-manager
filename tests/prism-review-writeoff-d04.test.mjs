import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  draftReviewReply,
  realSubmitDisabled,
  selectDraftTemplate,
  writeoffBusinessObject,
} from "../src/prism-review-writeoff.ts";

const platform = { id: "p1", source: "platform", body: "感谢光临", platform: "抖音来客" };
const fallback = { id: "f1", source: "fallback", body: "本店兜底回复", platform: "抖音来客" };

test("D04 评价草稿优先平台模板", () => {
  const picked = selectDraftTemplate([fallback, platform], "抖音来客");
  assert.equal(picked?.id, "p1");
  const draft = draftReviewReply({
    reviewId: "rv-1",
    platform: "抖音来客",
    templates: [fallback, platform],
  });
  assert.equal(draft.branch, "draft");
  assert.equal(draft.source, "platform");
  assert.equal(draft.submit, false);
});

test("D04 缺 ID 走独立分支", () => {
  const draft = draftReviewReply({ platform: "抖音来客", templates: [platform] });
  assert.equal(draft.branch, "missing_id");
  const writeoff = writeoffBusinessObject({ kind: "birthday_coupon" });
  assert.equal(writeoff.branch, "missing_id");
});

test("D04 未知提交走独立分支", () => {
  const draft = draftReviewReply({
    reviewId: "rv-2",
    platform: "抖音来客",
    templates: [platform],
    submitState: "unknown",
  });
  assert.equal(draft.branch, "unknown_submit");
  const writeoff = writeoffBusinessObject({
    kind: "unresolved_review",
    objectId: "rv-2",
    submitState: "unknown",
  });
  assert.equal(writeoff.branch, "unknown_submit");
});

test("D04 模板为空走独立分支", () => {
  const draft = draftReviewReply({
    reviewId: "rv-3",
    platform: "抖音来客",
    templates: [{ id: "empty", source: "platform", body: "  ", platform: "抖音来客" }],
  });
  assert.equal(draft.branch, "template_missing");
});

test("D04 生日券、商品整改、未决评价按业务对象核销", () => {
  for (const [kind, objectId] of [
    ["birthday_coupon", "coupon-88"],
    ["product_rectify", "sku-19"],
    ["unresolved_review", "rv-9"],
  ]) {
    const result = writeoffBusinessObject({ kind, objectId });
    assert.equal(result.branch, "writeoff");
    assert.equal(result.objectId, objectId);
    assert.equal(result.kind, kind);
  }
});

test("D04 无真实提交", () => {
  assert.equal(realSubmitDisabled(), true);
  const draft = draftReviewReply({
    reviewId: "rv-4",
    platform: "抖音来客",
    templates: [platform],
  });
  assert.equal(draft.submit, false);
});

test("D04 Rust 核销入口存在且禁止真实提交", () => {
  const rust = readFileSync(new URL("../src-tauri/src/review_reply_policy.rs", import.meta.url), "utf8");
  for (const needle of [
    "pub fn draft_review_with_platform_template",
    "pub fn writeoff_review_business_object",
    "MissingId",
    "UnknownSubmit",
    "EmptyTemplate",
    "BirthdayCoupon",
    "ProductRectify",
    "UnresolvedReview",
  ]) {
    assert.equal(rust.includes(needle), true, needle);
  }
});
