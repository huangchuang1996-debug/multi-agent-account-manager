//! H49-B 1230B：真实形状脱敏虚构账本契约测试（独立文件）。
//!
//! 真实 `review-reply-ledger.json` 的 `replies` 是映射而非数组；本文件只走
//! `review_reply_policy` 的公开契约入口（文档反序列化 → 归一化 → 只读预演
//! → 逐条门 → 回查 → 展示对账 → 一体入口）。所有标识均为 `fictional-*` /
//! 虚构样例，永不触碰真实商家、发送器或顾客正文。

#[cfg(test)]
mod review_reply_ledger_doc_tests {
    use crate::approval_policy::ACTION_EXTERNAL_WRITE;
    use crate::review_reply_policy::*;
    use crate::storage::{
        ApprovalActionRecord, ApprovalCallContext, ApprovalEvent, ApprovalGrant,
        ApprovalGrantStatus,
    };
    use std::collections::BTreeMap;

    const NOW: u64 = 1_797_687_000_000; // 北京 2026-12-19 21:30:00

    fn grant() -> ApprovalGrant {
        ApprovalGrant {
            id: "grant-fictional".into(),
            decision_id: "decision-fictional".into(),
            rule_version: "3.1".into(),
            work_order_id: "fictional-work-order".into(),
            subtask_id: String::new(),
            work_epoch: String::new(),
            group_id: Some("group-fictional".into()),
            seat_id: "seat-02".into(),
            account: None,
            account_alias: "02 评价执行".into(),
            store_id: "fictional-store".into(),
            platform: "douyin".into(),
            tools: vec![REVIEW_REPLY_TOOL.into()],
            resources: vec!["review:douyin:fictional-store".into()],
            actions: vec![ACTION_EXTERNAL_WRITE.into()],
            publish_allowed: false,
            external_send_allowed: true,
            valid_from_ms: NOW - 60_000,
            expires_at_ms: NOW + 3_600_000,
            max_actions: 5,
            used_actions: 0,
            status: ApprovalGrantStatus::Active,
            created_by: "team:owner".into(),
            created_at_ms: NOW - 60_000,
            updated_at_ms: NOW - 60_000,
            revoked_at_ms: 0,
            revoke_reason: String::new(),
            handoffs: Vec::new(),
        }
    }

    fn context() -> ApprovalCallContext {
        ApprovalCallContext {
            group_id: Some("group-fictional".into()),
            work_order_id: "fictional-work-order".into(),
            subtask_id: String::new(),
            decision_id: "decision-fictional".into(),
            rule_version: "3.1".into(),
            work_epoch: String::new(),
            seat_id: "seat-02".into(),
            account: None,
            store_id: "fictional-store".into(),
            platform: "douyin".into(),
            session_id: "fictional-batch".into(),
            device_id: "fictional-machine".into(),
            task_status: String::new(),
        }
    }

    fn batch() -> ReviewReplyBatch {
        ReviewReplyBatch {
            id: "fictional-batch-2026-12-19-2130".into(),
            business_day: "2026-12-19".into(),
            scheduled_name: DAILY_REVIEW_BATCH.into(),
            sequence_no: 1,
        }
    }

    fn executor() -> ReviewExecutorAuthority {
        ReviewExecutorAuthority {
            executor_id: "seat-02".into(),
            expected_executor_id: "seat-02".into(),
            generation: 7,
            expected_generation: 7,
            active: true,
        }
    }

    fn review(id: &str) -> ReviewItem {
        ReviewItem {
            platform: "douyin".into(),
            merchant_subject: "merchant-fictional".into(),
            entity_id: "fictional-store".into(),
            review_id: id.into(),
            revision: 3,
            created_at: Some(TrustedInstant::platform(NOW - 30 * 60_000)),
            fetched_at: Some(TrustedInstant::trusted_local(NOW - 30 * 60_000)),
            sentiment: ReviewSentiment::Positive,
            state: ReviewReplyState::NotReplied,
            topics: vec!["服务".into()],
            variables: BTreeMap::new(),
            merchant_replied: false,
            follow_up_present: false,
        }
    }

    fn template(id: &str, source: ReviewTemplateSource) -> ReviewReplyTemplate {
        ReviewReplyTemplate {
            id: id.into(),
            source,
            platform: "douyin".into(),
            entity_id: "fictional-store".into(),
            topics: vec!["服务".into()],
            body: "感谢您对{{store_short}}的认可，我们会继续保持。".into(),
            required_variables: vec!["store_short".into()],
            default_variables: BTreeMap::from([("store_short".into(), "虚构店".into())]),
            enabled: true,
            approved_decision_id: "decision-fictional".into(),
            rule_version: "3.1".into(),
        }
    }

    fn job<'a>(
        batch: &'a ReviewReplyBatch,
        context: &'a ApprovalCallContext,
        reviews: &'a [ReviewItem],
        templates: &'a [ReviewReplyTemplate],
        executor: &'a ReviewExecutorAuthority,
    ) -> ReviewReplyBatchJob<'a> {
        ReviewReplyBatchJob {
            batch,
            expected_business_day: "2026-12-19",
            context,
            reviews,
            templates,
            template_load_error: None,
            executor,
            trusted_clock: Some(TrustedClock::trusted_local(NOW)),
            now_ms: NOW,
            device_id: "fictional-machine",
        }
    }

    fn prepared_draft(
        review_id: &str,
    ) -> (
        Vec<ApprovalGrant>,
        Vec<ApprovalActionRecord>,
        Vec<ApprovalEvent>,
        Vec<ReviewItem>,
        Vec<ReviewReplyTemplate>,
        ReviewReplyDraft,
    ) {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review(review_id)];
        let templates = vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = result
            .items
            .iter()
            .find_map(|item| match item {
                ReviewReplyItemOutcome::Eligible { draft } => Some(draft.clone()),
                _ => None,
            })
            .expect("expected an eligible fictional draft");
        (grants, actions, events, reviews, templates, draft)
    }

    /// 真实形状的映射文档：replies 是对象、键即行 id；含正文/非白名单键
    /// 验证反序列化即丢弃。
    fn real_map_doc() -> LegacyReplyLedgerFile {
        serde_json::from_str(
            r#"{
              "replies": {
                "row-early": {
                  "sha256": "a1b2c3",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                             "entity_id": "fictional-store", "review_id": "fictional-early", "revision": 3},
                  "state": "displayed",
                  "reserved_at": "2026-12-19T22:42:51.144386+00:00",
                  "updated_at": "2026-12-19T22:42:58+00:00",
                  "evidence": {"path": "evidence/fictional-early.png", "note": "MUST-DROP"},
                  "body": "CUSTOMER-TEXT-MUST-DROP"
                },
                "row-timeout-a": {
                  "sha256": "t0a",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                             "entity_id": "fictional-store", "review_id": "fictional-timeout-a", "revision": 3},
                  "state": "submission_unknown",
                  "reserved_at": "2026-12-19T14:20:00Z",
                  "updated_at": "2026-12-19T14:30:00Z"
                },
                "row-timeout-b": {
                  "sha256": "t0b",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                             "entity_id": "fictional-store", "review_id": "fictional-timeout-b", "revision": 3},
                  "state": "submission_unknown",
                  "reserved_at": "2026-12-19T14:21:00Z",
                  "updated_at": "2026-12-19T14:31:00Z"
                }
              }
            }"#,
        )
        .expect("real map-shaped replies document must deserialize")
    }

    /// 真实 replies 为映射：行 id 落到 row.key，UTC 时间换算，正文/未知键
    /// 结构性丢弃；数组导出形状同样可解析。
    #[test]
    fn real_map_shape_replies_deserialize_desensitized() {
        let doc = real_map_doc();
        assert_eq!(doc.replies.len(), 3);
        let by_key: BTreeMap<_, _> = doc
            .replies
            .iter()
            .map(|row| (row.key.as_str(), row))
            .collect();
        assert!(by_key.contains_key("row-early"));
        let serialized = serde_json::to_string(&doc).unwrap();
        assert!(!serialized.contains("MUST-DROP"));

        let rows = raw_rows_from_legacy_ledger_file(&doc);
        assert_eq!(rows.len(), 3);
        let early = rows.iter().find(|r| r.review_id == "fictional-early").unwrap();
        assert_eq!(early.key, "row-early", "映射键回填为行键");
        assert_eq!(early.reserved_at_ms, Some(1_797_720_171_144));
        assert_eq!(early.updated_at_ms, Some(NOW + 33_178_000));
        assert!(early.final_text.is_empty());
        assert_eq!(early.evidence.get("note"), None);

        let norm = normalize_legacy_review_ledger(&rows);
        assert_eq!(norm.entries.len(), 3);
        assert!(norm.rejected.is_empty());
        // 数组导出形状仍可解析（向前兼容）。
        let list_doc: LegacyReplyLedgerFile = serde_json::from_str(
            r#"{"replies": [{"sha256": "x", "review": {"platform": "douyin",
              "merchant_subject": "merchant-fictional", "entity_id": "fictional-store",
              "review_id": "fictional-array", "revision": 3}, "state": "pending"}]}"#,
        )
        .unwrap();
        assert_eq!(list_doc.replies.len(), 1);
    }

    /// 平台模板优先：备案模板主题命中更多时仍选 platform_template；
    /// 只有平台模板未命中时才允许备案拟稿；两者皆无 → 暂停不发。
    #[test]
    fn template_priority_and_draft_only_without_template() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("fictional-tpl")];
        // 备案模板带更多主题命中，仍不得压过平台模板。
        let mut fallback = template("tpl-fallback", ReviewTemplateSource::ApprovedFallback);
        fallback.topics = vec!["服务".into(), "环境".into(), "价格".into()];
        let templates = vec![
            template("tpl-platform", ReviewTemplateSource::PlatformTemplate),
            fallback,
        ];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = result
            .items
            .iter()
            .find_map(|item| match item {
                ReviewReplyItemOutcome::Eligible { draft } => Some(draft.clone()),
                _ => None,
            })
            .expect("eligible draft");
        assert_eq!(draft.template_id, "tpl-platform");
        assert_eq!(draft.template_source, ReviewTemplateSource::PlatformTemplate);

        // 平台模板不命中主题、仅备案命中 → 备案拟稿允许。
        let reviews2 = vec![{
            let mut r = review("fictional-tpl2");
            r.topics = vec!["环境".into()];
            r
        }];
        let mut grants2 = vec![grant()];
        let mut actions2 = Vec::new();
        let mut events2 = Vec::new();
        let fallback_only = vec![{
            let mut t = template("tpl-fallback", ReviewTemplateSource::ApprovedFallback);
            t.topics = vec!["环境".into()];
            t
        }];
        let result2 = evaluate_review_reply_batch(
            &mut grants2,
            &mut actions2,
            &mut events2,
            &job(&batch, &context, &reviews2, &fallback_only, &executor),
        );
        let draft2 = result2
            .items
            .iter()
            .find_map(|item| match item {
                ReviewReplyItemOutcome::Eligible { draft } => Some(draft.clone()),
                _ => None,
            })
            .expect("fallback draft only when platform template unmatched");
        assert_eq!(draft2.template_source, ReviewTemplateSource::ApprovedFallback);

        // 两类模板都不命中 → Held/template_missing，绝不拟稿发送。
        let mut grants3 = vec![grant()];
        let mut actions3 = Vec::new();
        let mut events3 = Vec::new();
        let result3 = evaluate_review_reply_batch(
            &mut grants3,
            &mut actions3,
            &mut events3,
            &job(&batch, &context, &reviews2, &[], &executor),
        );
        assert!(result3.items.iter().all(|item| matches!(
            item,
            ReviewReplyItemOutcome::Held { code, .. } if code == "template_missing"
        )));
        assert!(actions3.is_empty(), "无模板不得产生预留动作");
    }

    /// 模板目录存在但读取失败 → 全量 Forbidden，暂停不重发。
    #[test]
    fn template_present_but_unloadable_pauses_everything() {
        let (grants, actions, events, reviews, templates, draft) =
            prepared_draft("fictional-loaderr");
        let executor = executor();
        let batch = batch();
        let context = context();
        let mut j = job(&batch, &context, &reviews, &templates, &executor);
        j.template_load_error = Some("template dir unreadable".into());
        let preview = preview_review_reply_pipeline(
            &grants,
            &actions,
            &events,
            &[draft],
            &[],
            &j,
        );
        let decisions = review_send_gate_from_preview(&preview);
        assert!(!decisions.is_empty());
        assert!(decisions.iter().all(|d| d.gate == ReviewSendGate::Forbidden));
        assert!(decisions
            .iter()
            .all(|d| d.code == "template_catalog_unavailable"));
    }

    /// 好评夹差评（Mixed）→ internal_alert，禁发不产草稿。
    #[test]
    fn positive_with_complaint_routes_to_internal_alert() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let mut mixed = review("fictional-mixed");
        mixed.sentiment = ReviewSentiment::Mixed;
        let reviews = vec![mixed];
        let templates = vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert!(result.items.iter().all(|item| matches!(
            item,
            ReviewReplyItemOutcome::InternalAlert { .. }
        )));
        assert!(actions.is_empty());
        let gate = review_send_gate_from_preview(&preview_review_reply_pipeline(
            &grants,
            &actions,
            &events,
            &[],
            &[],
            &job(&batch, &context, &reviews, &templates, &executor),
        ));
        assert!(gate.iter().all(|d| d.gate == ReviewSendGate::Forbidden));
    }

    /// 跨进程重启后（grants/actions/draft serde 往返）两笔未知只回查不重发。
    #[test]
    fn restart_rechecks_two_unknowns_never_resends() {
        let (grants, mut actions, mut events, reviews, templates, draft_a) =
            prepared_draft("fictional-timeout-a");
        let (g2, mut a2, mut e2, mut r2, _t2, draft_b) =
            prepared_draft("fictional-timeout-b");
        let mut grants = grants;
        grants.extend(g2);
        actions.append(&mut a2);
        events.append(&mut e2);
        let mut all_reviews = reviews;
        all_reviews.append(&mut r2);
        let batch = batch();
        let context = context();
        let executor = executor();

        for (idx, draft) in [&draft_a, &draft_b].iter().enumerate() {
            finalize_review_reply_submission(
                &mut actions,
                &mut events,
                draft,
                ReviewSendObservation::ResultUnknown {
                    reason: format!("fictional submit timed out {idx}"),
                },
                NOW + 1_000,
                "fictional-machine",
            );
        }

        // 进程重启：全部状态经 serde 往返重建。
        let grants: Vec<ApprovalGrant> =
            serde_json::from_str(&serde_json::to_string(&grants).unwrap()).unwrap();
        let actions: Vec<ApprovalActionRecord> =
            serde_json::from_str(&serde_json::to_string(&actions).unwrap()).unwrap();
        let events: Vec<ApprovalEvent> =
            serde_json::from_str(&serde_json::to_string(&events).unwrap()).unwrap();
        let drafts: Vec<ReviewReplyDraft> = serde_json::from_str(
            &serde_json::to_string(&vec![draft_a, draft_b]).unwrap(),
        )
        .unwrap();
        let doc = real_map_doc();
        let out = reconcile_2130_review_reply_ledger_document(
            &grants,
            &actions,
            &events,
            &drafts,
            &doc,
            &job(&batch, &context, &all_reviews, &templates, &executor),
        );
        let recheck_keys: Vec<String> = out
            .rechecks
            .iter()
            .map(|d| d.dedupe_key.clone())
            .collect();
        for draft in &drafts {
            assert!(
                recheck_keys.contains(&draft.dedupe_key),
                "未知行必须只回查: {}",
                draft.dedupe_key
            );
        }
        assert!(out
            .rechecks
            .iter()
            .all(|d| d.resend_blocked && !d.final_display));
        assert_eq!(out.tally.unknown_submission.len(), 2);
        // 幂等：同一文档再次对账结果一致。
        let out2 = reconcile_2130_review_reply_ledger_document(
            &grants,
            &actions,
            &events,
            &drafts,
            &doc,
            &job(&batch, &context, &all_reviews, &templates, &executor),
        );
        assert_eq!(out.tally, out2.tally);
    }

    /// 实际展示归属：旧台账 UTC 22:42 → 北京次日 06:42 早班、UTC 15:40 →
    /// 北京 23:40 晚班；本管道展示才计 batch_2130。重复派发防护：同评价
    /// 再评估不产生第二预留，门归约到同一 draft_ref。
    #[test]
    fn display_attribution_and_duplicate_dispatch_protection() {
        let (grants, actions, events, mut reviews, templates, drafts) = {
            let (g, a, e, r1, t, d1) = prepared_draft("fictional-early");
            let (g2, a2, e2, r2, _t2, d2) = prepared_draft("fictional-late");
            let mut grants = g;
            grants.extend(g2);
            let mut actions = a;
            actions.extend(a2);
            let mut events = e;
            events.extend(e2);
            let mut reviews = r1;
            reviews.extend(r2);
            (grants, actions, events, reviews, t, vec![d1, d2])
        };
        let batch = batch();
        let context = context();
        let executor = executor();
        let doc: LegacyReplyLedgerFile = serde_json::from_str(
            r#"{
              "replies": {
                "row-early": {
                  "sha256": "a1",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                             "entity_id": "fictional-store", "review_id": "fictional-early", "revision": 3},
                  "state": "displayed",
                  "reserved_at": "2026-12-19T22:42:51Z",
                  "updated_at": "2026-12-19T22:42:58Z",
                  "evidence": {"path": "evidence/early.png"}
                },
                "row-late": {
                  "sha256": "a2",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                             "entity_id": "fictional-store", "review_id": "fictional-late", "revision": 3},
                  "state": "displayed",
                  "reserved_at": "2026-12-19T15:38:00Z",
                  "updated_at": "2026-12-19T15:40:00Z",
                  "evidence": {"path": "evidence/late.png"}
                }
              }
            }"#,
        )
        .unwrap();
        let out = reconcile_2130_review_reply_ledger_document(
            &grants,
            &actions,
            &events,
            &drafts,
            &doc,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert_eq!(out.tally.early_shift_displayed, vec![drafts[0].dedupe_key.clone()]);
        assert_eq!(out.tally.late_program_displayed, vec![drafts[1].dedupe_key.clone()]);
        assert!(out.tally.batch_2130_displayed.is_empty());
        for draft in &drafts {
            let d = out
                .decisions
                .iter()
                .find(|d| d.dedupe_key == draft.dedupe_key)
                .unwrap();
            assert_eq!(d.display_origin, ReviewSendDisplayOrigin::LegacyProgram);
            assert!(!d.batch_display);
            assert!(d.resend_blocked);
        }

        // 重复派发防护：同评价再次评估不产生新预留，dedupe 到同一 draft。
        let mut grants2 = vec![grant()];
        let mut actions2 = Vec::new();
        let mut events2 = Vec::new();
        let review_dup = vec![reviews.remove(0)];
        let j = job(&batch, &context, &review_dup, &templates, &executor);
        let r1 = evaluate_review_reply_batch(&mut grants2, &mut actions2, &mut events2, &j);
        let first_reserved = actions2.len();
        let r2 = evaluate_review_reply_batch(&mut grants2, &mut actions2, &mut events2, &j);
        assert_eq!(
            actions2.len(),
            first_reserved,
            "同评价重复评估不得产生第二预留"
        );
        let drafts2: Vec<_> = r1
            .items
            .iter()
            .chain(r2.items.iter())
            .filter_map(|item| match item {
                ReviewReplyItemOutcome::Eligible { draft } => Some(draft.dedupe_key.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(drafts2.len(), 1);
    }

    /// 21:30 分批核验：截止前 21:29:59 属本批、恰 21:30:00 进次日、
    /// 21:30 后获取的评价进次日；昨日遗留仍可进本批。
    #[test]
    fn batch_2130_boundary_attribution() {
        let batch = batch();
        let context = context();
        let executor = executor();
        let templates = vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];

        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        // 21:29:59 产生 → 本批；恰好 21:30:00 → 次日。created_at 不得晚于
        // fetched_at（时间倒挂只回查）。
        let mut before = review("fictional-before");
        before.created_at = Some(TrustedInstant::platform(NOW - 60_000));
        before.fetched_at = Some(TrustedInstant::trusted_local(NOW - 1_000));
        let mut at_cutoff = review("fictional-at-cutoff");
        at_cutoff.created_at = Some(TrustedInstant::platform(NOW));
        at_cutoff.fetched_at = Some(TrustedInstant::trusted_local(NOW));
        let mut after = review("fictional-after");
        after.created_at = Some(TrustedInstant::platform(NOW + 60_000));
        after.fetched_at = Some(TrustedInstant::trusted_local(NOW + 60_000));
        let reviews = vec![before, at_cutoff, after];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let disposition_of = |id: &str| {
            result
                .items
                .iter()
                .find(|item| match item {
                    ReviewReplyItemOutcome::Eligible { draft } => draft.review_id == id,
                    ReviewReplyItemOutcome::Deferred { review_id, .. }
                    | ReviewReplyItemOutcome::Held { review_id, .. }
                    | ReviewReplyItemOutcome::Skipped { review_id, .. }
                    | ReviewReplyItemOutcome::InternalAlert { review_id, .. }
                    | ReviewReplyItemOutcome::Recheck { review_id, .. } => review_id == id,
                })
                .map(|item| match item {
                    ReviewReplyItemOutcome::Eligible { .. } => "eligible",
                    ReviewReplyItemOutcome::Deferred { .. } => "deferred",
                    ReviewReplyItemOutcome::Held { .. } => "held",
                    ReviewReplyItemOutcome::Skipped { .. } => "skipped",
                    ReviewReplyItemOutcome::InternalAlert { .. } => "internal_alert",
                    ReviewReplyItemOutcome::Recheck { .. } => "recheck",
                })
                .expect("outcome row")
        };
        assert_eq!(disposition_of("fictional-before"), "eligible");
        assert_eq!(disposition_of("fictional-at-cutoff"), "deferred");
        assert_eq!(disposition_of("fictional-after"), "deferred");
    }

    /// 1238B/1245B：缺 replies、null、字符串等结构异常必须失败关闭——
    /// 全量 NeedsCheck 暂停待核，绝不能当空台账放行本来合格的评价。
    #[test]
    fn malformed_replies_field_fails_closed() {
        let batch = batch();
        let context = context();
        let executor = executor();
        let grants = vec![grant()];
        let reviews = vec![review("fictional-eligible")];
        let templates = vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];
        let job = job(&batch, &context, &reviews, &templates, &executor);

        // 对照：合法空台账下该评价应 AllowedPreview。
        let baseline = reconcile_2130_review_reply_ledger_value(
            &grants, &[], &[], &[],
            &serde_json::json!({"replies": {}}),
            &job,
        );
        assert_eq!(baseline.decisions[0].gate, ReviewSendGate::AllowedPreview);

        for (label, doc) in [
            ("missing replies", serde_json::json!({})),
            ("null replies", serde_json::json!({"replies": null})),
            ("string replies", serde_json::json!({"replies": "x"})),
            ("non-object doc", serde_json::json!([])),
            ("absent ledger", serde_json::Value::Null),
        ] {
            let out = reconcile_2130_review_reply_ledger_value(
                &grants, &[], &[], &[], &doc, &job,
            );
            assert_eq!(out.normalization.entries.len(), 0, "{label}");
            assert_eq!(out.normalization.rejected.len(), 1, "{label}");
            assert_eq!(
                out.normalization.rejected[0].code, "legacy_ledger_structure_invalid",
                "{label}"
            );
            assert!(!out.decisions.is_empty(), "{label}");
            assert!(
                out.decisions
                    .iter()
                    .all(|d| d.gate == ReviewSendGate::NeedsCheck
                        && d.code == "legacy_ledger_structure_invalid"
                        && d.resend_blocked
                        && d.must_recheck
                        && !d.final_display),
                "{label}: 异常必须暂停待核，不得放行"
            );
            assert_eq!(out.rechecks.len(), out.decisions.len(), "{label}");
        }
    }

    /// 1238B/1245B：行形状损坏（映射值不是行对象）→ unparseable，同样失败关闭。
    #[test]
    fn corrupt_row_shape_fails_closed() {
        let batch = batch();
        let context = context();
        let executor = executor();
        let grants = vec![grant()];
        let reviews = vec![review("fictional-eligible")];
        let templates = vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];
        let doc = serde_json::json!({"replies": {"row-x": "junk-not-a-row"}});
        let out = reconcile_2130_review_reply_ledger_value(
            &grants, &[], &[], &[],
            &doc,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert_eq!(out.normalization.rejected[0].code, "legacy_ledger_unparseable");
        assert!(out
            .decisions
            .iter()
            .all(|d| d.gate == ReviewSendGate::NeedsCheck));
    }

    /// 1238B/1245B：映射键与行内 key/sha256 矛盾 → 行入 rejected，所声称的
    /// 评价强制 NeedsCheck（不得因行被剔出而当空台账放行）；真实文件键即
    /// sha256（64-hex）、行不带内联 sha256 → 键回填 sha256 且无矛盾；
    /// 非 hex 键 + sha256 不同属正常（键是行 id、sha256 是内容哈希）。
    #[test]
    fn conflicting_map_key_pauses_claimed_review() {
        let batch = batch();
        let context = context();
        let executor = executor();
        let grants = vec![grant()];
        let reviews = vec![
            review("fictional-claimed"),
            review("fictional-sha256ed"),
            review("fictional-normal"),
            review("fictional-real-key"),
        ];
        let templates = vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];
        let hex_key = "a".repeat(64);
        let real_key = "f".repeat(64);
        let doc = serde_json::json!({
            "replies": {
                "map-key-real": {
                    "key": "map-key-other",
                    "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                               "entity_id": "fictional-store", "review_id": "fictional-claimed", "revision": 3},
                    "state": "pending"
                },
                hex_key: {
                    "sha256": "b".repeat(64),
                    "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                               "entity_id": "fictional-store", "review_id": "fictional-sha256ed", "revision": 3},
                    "state": "pending"
                },
                "row-normal": {
                    "sha256": "b".repeat(64),
                    "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                               "entity_id": "fictional-store", "review_id": "fictional-normal", "revision": 3},
                    "state": "pending"
                },
                real_key.clone(): {
                    "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                               "entity_id": "fictional-store", "review_id": "fictional-real-key", "revision": 3},
                    "state": "pending"
                }
            }
        });
        let out = reconcile_2130_review_reply_ledger_value(
            &grants, &[], &[], &[],
            &doc,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert_eq!(out.normalization.rejected.len(), 2);
        let codes: Vec<_> = out
            .normalization
            .rejected
            .iter()
            .map(|r| r.code.as_str())
            .collect();
        assert!(codes.contains(&"legacy_key_conflict"));
        assert!(codes.contains(&"legacy_sha256_mismatch"));
        // 矛盾行不入 entries；非 hex 键行与真实 sha256 键行正常归一化。
        assert_eq!(out.normalization.entries.len(), 2);
        // 真实形状：64-hex 键回填行 key 与 sha256（主线 ab6bd1f 口径保留）。
        let real_entry = out
            .normalization
            .entries
            .iter()
            .find(|e| e.key == real_key)
            .expect("sha256-keyed real row must normalize");
        assert_eq!(real_entry.evidence.get("sha256").map(|s| s.as_str()), Some(real_key.as_str()));
        let gate_of = |id: &str| {
            let key = review_reply_dedupe_key(
                "douyin",
                "merchant-fictional",
                "fictional-store",
                id,
            );
            out.decisions
                .iter()
                .find(|d| d.dedupe_key == key)
                .unwrap()
                .clone()
        };
        for (id, code) in [
            ("fictional-claimed", "legacy_key_conflict"),
            ("fictional-sha256ed", "legacy_sha256_mismatch"),
        ] {
            let d = gate_of(id);
            assert_eq!(d.gate, ReviewSendGate::NeedsCheck, "{id}");
            assert_eq!(d.code, code, "{id}");
            assert!(d.resend_blocked && d.must_recheck, "{id}");
        }
        // 非矛盾行不带矛盾码（pending 行自身口径是 NeedsCheck，与矛盾无关）。
        for id in ["fictional-normal", "fictional-real-key"] {
            let d = gate_of(id);
            assert_ne!(d.code, "legacy_key_conflict");
            assert_ne!(d.code, "legacy_sha256_mismatch");
        }
    }

    /// 1321B：容器级 `serde(default)` 曾是漏洞根源——缺失的 `replies`
    /// 绕过 deserialize_replies 静默成空账。现在类型层即必填：
    /// `from_value::<LegacyReplyLedgerFile>` 对 `{}`/null/字符串直接
    /// `Err`，显式空映射/空数组才是 `Ok(0)`。
    #[test]
    fn typed_deserialization_requires_replies_field() {
        for (label, doc) in [
            ("missing replies", serde_json::json!({})),
            ("null replies", serde_json::json!({"replies": null})),
            ("string replies", serde_json::json!({"replies": "x"})),
            ("numeric replies", serde_json::json!({"replies": 7})),
            ("bool replies", serde_json::json!({"replies": true})),
        ] {
            assert!(
                serde_json::from_value::<LegacyReplyLedgerFile>(doc).is_err(),
                "{label}: 类型层必须拒绝，不得 Ok(0)"
            );
        }
        for (label, doc) in [
            ("empty map", serde_json::json!({"replies": {}})),
            ("empty array", serde_json::json!({"replies": []})),
        ] {
            let parsed = serde_json::from_value::<LegacyReplyLedgerFile>(doc)
                .unwrap_or_else(|e| panic!("{label}: 合法空账必须 Ok, got {e}"));
            assert!(parsed.replies.is_empty(), "{label}");
        }
    }

    /// 1321B：最外层请求级——请求 JSON 缺 `ledger`、ledger:{}、null 与显式
    /// 空账走同一条宿主路径，异常一律暂停待核、合法空正常放行。
    #[test]
    fn outermost_request_missing_or_empty_ledger() {
        let req_batch = batch();
        let req_context = context();
        let req_executor = executor();
        let req_templates =
            vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];
        let grants = vec![grant()];
        let reviews = vec![review("fictional-eligible")];
        let templates = vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];
        let job = job(
            &req_batch,
            &req_context,
            &reviews,
            &templates,
            &req_executor,
        );
        let request_for = |ledger_key: Option<serde_json::Value>| {
            let mut v = serde_json::to_value(ReviewReply2130ReconcileRequest {
                batch: req_batch.clone(),
                expected_business_day: "2026-12-19".into(),
                context: req_context.clone(),
                templates: req_templates.clone(),
                executor: req_executor.clone(),
                trusted_clock: Some(TrustedClock::trusted_local(NOW)),
                now_ms: NOW,
                device_id: "fictional-machine".into(),
                ledger: serde_json::json!({"replies": {}}),
                ..Default::default()
            })
            .unwrap();
            match ledger_key {
                Some(l) => v.as_object_mut().unwrap().insert("ledger".into(), l),
                None => v.as_object_mut().unwrap().remove("ledger"),
            };
            serde_json::from_value::<ReviewReply2130ReconcileRequest>(v).unwrap()
        };

        // 缺 ledger 键 / ledger:{} / null / 非对象 → 全量暂停待核。
        for (label, req) in [
            ("ledger key absent", request_for(None)),
            ("ledger {}", request_for(Some(serde_json::json!({})))),
            ("ledger null", request_for(Some(serde_json::Value::Null))),
            ("ledger string", request_for(Some(serde_json::json!("corrupt")))),
        ] {
            let out = reconcile_2130_review_reply_ledger_value(
                &grants, &[], &[], &[], &req.ledger, &job,
            );
            assert!(
                out.decisions
                    .iter()
                    .all(|d| d.gate == ReviewSendGate::NeedsCheck && d.resend_blocked),
                "{label}: 异常必须暂停待核"
            );
            assert_eq!(out.normalization.rejected.len(), 1, "{label}");
        }
        // 显式空数组与空映射 → 合法空账，正常放行。
        for (label, ledger) in [
            ("empty array", serde_json::json!({"replies": []})),
            ("empty map", serde_json::json!({"replies": {}})),
        ] {
            let req = request_for(Some(ledger));
            let out = reconcile_2130_review_reply_ledger_value(
                &grants, &[], &[], &[], &req.ledger, &job,
            );
            assert_eq!(out.decisions[0].gate, ReviewSendGate::AllowedPreview, "{label}");
            assert!(out.normalization.rejected.is_empty(), "{label}");
        }
    }

    /// 1321B：真实形状 3192 行虚构回放——sha256 键（64-hex）、`review_id:
    /// null` 走 `unique_locator`、数字 review_id、`store_id` 别名、
    /// `evidence: null`，全量归一化零 rejected 且身份解析正确。
    #[test]
    fn real_shape_3192_row_fictional_replay() {
        let batch = batch();
        let context = context();
        let executor = executor();
        let grants = vec![grant()];
        let mut replies = serde_json::Map::new();
        for i in 0..3192u32 {
            let sha = format!("{:064x}", i + 1);
            let review = match i % 4 {
                // unique_locator 行：review_id:null，身份在 unique_locator
                0 => serde_json::json!({"platform": "douyin", "store_id": "merchant-fictional",
                    "entity_id": "", "review_id": null,
                    "unique_locator": format!("fictional-locator-{i}"), "revision": 3}),
                // 数字 review_id
                1 => serde_json::json!({"platform": "douyin", "merchant_subject": "merchant-fictional",
                    "entity_id": "fictional-store", "review_id": 900000 + i, "revision": 3}),
                // evidence:null + merchant 别名
                2 => serde_json::json!({"platform": "douyin", "merchant": "merchant-fictional",
                    "entity_id": "fictional-store", "review_id": format!("fictional-null-ev-{i}"),
                    "revision": 3}),
                _ => serde_json::json!({"platform": "douyin", "merchant_subject": "merchant-fictional",
                    "entity_id": "fictional-store", "review_id": format!("fictional-bulk-{i}"),
                    "revision": 3}),
            };
            let mut row = serde_json::json!({
                "review": review,
                "state": "pending",
                "updated_at": "2026-12-19T10:00:00Z"
            });
            if i % 4 == 2 {
                row.as_object_mut().unwrap().insert("evidence".into(), serde_json::Value::Null);
            }
            replies.insert(sha, row);
        }
        let doc_value = serde_json::json!({"replies": replies});
        let doc = read_legacy_ledger_document(&doc_value).unwrap();
        let rows = ledger_doc_rows(&doc);
        assert_eq!(rows.raw.len(), 3192);
        assert!(rows.rejected.is_empty(), "合法真形状行不得有矛盾拒绝");
        let norm = normalize_legacy_review_ledger(&rows.raw);
        assert_eq!(norm.entries.len(), 3192);
        assert!(norm.rejected.is_empty());
        // 身份解析锁定：unique_locator、数字 ID、store_id/merchant 别名、
        // entity_id 空→主体回退。
        let by_rid = |rid: &str| {
            norm.entries
                .iter()
                .find(|e| e.review.review_id == rid)
                .unwrap_or_else(|| panic!("entry for {rid}"))
        };
        assert_eq!(by_rid("fictional-locator-0").review.entity_id, "merchant-fictional");
        assert_eq!(by_rid("fictional-locator-0").review.merchant_subject, "merchant-fictional");
        assert_eq!(by_rid("900001").review.review_id, "900001");
        assert_eq!(by_rid("fictional-null-ev-2").review.merchant_subject, "merchant-fictional");
        // 每行 sha256 键即行键（64-hex 键回填 key+sha256，无矛盾）。
        let first = norm
            .entries
            .iter()
            .find(|e| e.review.review_id == "fictional-locator-0")
            .unwrap();
        assert_eq!(first.key.len(), 64);
        assert_eq!(first.evidence.get("sha256").unwrap().len(), 64);
        // 全量经宿主入口：对账与门照常工作。
        let reviews = vec![review("fictional-locator-0")];
        let templates = vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];
        let out = reconcile_2130_review_reply_ledger_value(
            &grants, &[], &[], &[],
            &doc_value,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert!(out.normalization.rejected.is_empty());
    }

    /// 1238B/1245B：合法空台账（存在的 `replies:{}` 或 `replies:[]`）按现有
    /// 合同正常放行——与"缺失"严格区分。
    #[test]
    fn legit_empty_ledger_stays_normal() {
        let batch = batch();
        let context = context();
        let executor = executor();
        let grants = vec![grant()];
        let reviews = vec![review("fictional-eligible")];
        let templates = vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];
        let job = job(&batch, &context, &reviews, &templates, &executor);
        for doc in [
            serde_json::json!({"replies": {}}),
            serde_json::json!({"replies": []}),
        ] {
            let out = reconcile_2130_review_reply_ledger_value(
                &grants, &[], &[], &[], &doc, &job,
            );
            assert!(out.normalization.rejected.is_empty());
            assert_eq!(out.decisions[0].gate, ReviewSendGate::AllowedPreview);
        }
    }

    /// 1238B/1245B：3192 行合法映射兼容 + 去重——大文件全量归一化无
    /// rejected，同键行 dedupe 后只占一个门决策。
    #[test]
    fn large_valid_map_still_compatible() {
        let batch = batch();
        let context = context();
        let executor = executor();
        let grants = vec![grant()];
        let mut replies = serde_json::Map::new();
        for i in 0..3192 {
            replies.insert(
                format!("row-{i}"),
                serde_json::json!({
                    "sha256": format!("s{i}"),
                    "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                               "entity_id": "fictional-store",
                               "review_id": format!("fictional-bulk-{i}"), "revision": 3},
                    "state": "pending",
                    "updated_at": "2026-12-19T10:00:00Z"
                }),
            );
        }
        let doc_value = serde_json::json!({"replies": replies});
        let doc = read_legacy_ledger_document(&doc_value).unwrap();
        let rows = ledger_doc_rows(&doc);
        assert_eq!(rows.raw.len(), 3192);
        assert!(rows.rejected.is_empty());
        let norm = normalize_legacy_review_ledger(&rows.raw);
        assert_eq!(norm.entries.len(), 3192);
        assert!(norm.rejected.is_empty());

        // 去重：一个键两份行（不同映射键同评价）只产一个门决策。
        let reviews = vec![review("fictional-bulk-0")];
        let templates = vec![template("tpl-platform", ReviewTemplateSource::PlatformTemplate)];
        let mut dup_replies = serde_json::Map::new();
        for key in ["row-dup-a", "row-dup-b"] {
            dup_replies.insert(
                key.into(),
                serde_json::json!({
                    "sha256": "same",
                    "review": {"platform": "douyin", "merchant_subject": "merchant-fictional",
                               "entity_id": "fictional-store", "review_id": "fictional-bulk-0", "revision": 3},
                    "state": "pending"
                }),
            );
        }
        let out = reconcile_2130_review_reply_ledger_value(
            &grants, &[], &[], &[],
            &serde_json::json!({"replies": dup_replies}),
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let key = review_reply_dedupe_key(
            "douyin",
            "merchant-fictional",
            "fictional-store",
            "fictional-bulk-0",
        );
        assert_eq!(
            out.decisions
                .iter()
                .filter(|d| d.dedupe_key == key)
                .count(),
            1,
            "同 dedupe 键只出一个门决策"
        );
    }

    /// H51B2：同为平台自设模板时本店优先于全店通配（`*`），与目录顺序无关；
    /// 本店无主题的通用模板也优先于命中主题的通配模板；发前复核选到同一模板。
    #[test]
    fn store_platform_template_outranks_all_store_template() {
        let mut store_tpl = template("tpl-store", ReviewTemplateSource::PlatformTemplate);
        store_tpl.body = "本店专属：感谢{{store_short}}".into();
        let mut all_tpl = template("tpl-all", ReviewTemplateSource::PlatformTemplate);
        all_tpl.entity_id = "*".into();
        all_tpl.body = "通用：感谢{{store_short}}".into();
        let mut store_generic = store_tpl.clone();
        store_generic.id = "tpl-store-generic".into();
        store_generic.topics = vec![];
        let mut fallback = template("tpl-fallback", ReviewTemplateSource::ApprovedFallback);
        fallback.topics = vec!["服务".into(), "环境".into()];
        let cases = [
            ("本店在前", vec![store_tpl.clone(), all_tpl.clone()], "tpl-store"),
            ("通配在前", vec![all_tpl.clone(), store_tpl.clone()], "tpl-store"),
            ("本店通用 vs 通配命中", vec![all_tpl.clone(), store_generic.clone()], "tpl-store-generic"),
            ("仅通配平台模板仍优先于备案", vec![fallback.clone(), all_tpl.clone()], "tpl-all"),
        ];
        let (b, c, e) = (batch(), context(), executor());
        for (label, catalog, expected) in cases {
            let mut grants = vec![grant()];
            let (mut actions, mut events) = (Vec::new(), Vec::new());
            let reviews = vec![review("fictional-store-tpl")];
            let result = evaluate_review_reply_batch(
                &mut grants, &mut actions, &mut events,
                &job(&b, &c, &reviews, &catalog, &e),
            );
            let draft = result.items.iter().find_map(|i| match i {
                ReviewReplyItemOutcome::Eligible { draft } => Some(draft.clone()),
                _ => None,
            }).unwrap_or_else(|| panic!("{label}: 应产出草稿"));
            assert_eq!(draft.template_id, expected, "{label}");
            assert_eq!(draft.template_source, ReviewTemplateSource::PlatformTemplate, "{label}");
            // 发前复核用倒序目录：选模板不依赖顺序，草稿指纹仍成立。
            let mut reversed = catalog.clone();
            reversed.reverse();
            let pre = preflight_review_reply_send(
                &grants, &actions, &draft,
                ReviewSendCheck {
                    latest_review: &reviews[0],
                    templates: &reversed,
                    template_load_error: None,
                    executor: &e,
                    now_ms: NOW + 60_000,
                },
            );
            assert!(pre.allow, "{label}: 倒序目录发前复核应放行, got {}", pre.code);
        }
    }

    /// H51B2：真实 Windows 台账结构（映射、无正文）的三态——平台已展示、
    /// 提交未知、未发送(blocked)——及未识别状态，全部阻止重发；仅无台账记录
    /// 的新评价可拟稿；人工已回复跳过。重复重启（文档两次往返）判定不漂移。
    #[test]
    fn real_shape_displayed_unknown_unsent_never_resend_across_restarts() {
        let raw = r#"{"replies":{
          "k-disp": {"review":{"platform":"douyin","merchant_subject":"merchant-fictional","entity_id":"fictional-store","review_id":"r-disp","revision":3},"state":"displayed","updated_at":"2026-12-19T13:00:00Z"},
          "k-unk":  {"review":{"platform":"douyin","merchant_subject":"merchant-fictional","entity_id":"fictional-store","review_id":"r-unk","revision":3},"state":"submission_unknown","updated_at":"2026-12-19T13:00:00Z"},
          "k-blk":  {"review":{"platform":"douyin","merchant_subject":"merchant-fictional","entity_id":"fictional-store","review_id":"r-blk","revision":3},"state":"blocked","updated_at":"2026-12-19T13:00:00Z"},
          "k-res":  {"review":{"platform":"douyin","merchant_subject":"merchant-fictional","entity_id":"fictional-store","review_id":"r-res","revision":3},"state":"reserved","updated_at":"2026-12-19T13:00:00Z"}
        }}"#;
        let mut manual = review("r-manual");
        manual.merchant_replied = true;
        manual.state = ReviewReplyState::ManuallyReplied;
        let reviews = vec![
            review("r-disp"), review("r-unk"), review("r-blk"), review("r-res"),
            review("r-fresh"), manual,
        ];
        let tpls = vec![template("tpl-store", ReviewTemplateSource::PlatformTemplate)];
        let (b, c, e) = (batch(), context(), executor());
        let j = job(&b, &c, &reviews, &tpls, &e);
        let mut doc: LegacyReplyLedgerFile = serde_json::from_str(raw).unwrap();
        let mut previous: Option<Vec<(String, ReviewSendGate, String)>> = None;
        for restart in 0..3 {
            let out = reconcile_2130_review_reply_ledger_document(&[grant()], &[], &[], &[], &doc, &j);
            assert!(out.normalization.rejected.is_empty(), "第 {restart} 次: 合法真实形状不得拒收");
            let by_id: BTreeMap<_, _> = out.decisions.iter().map(|d| (d.review_id.as_str(), d)).collect();
            for id in ["r-disp", "r-unk", "r-blk", "r-res"] {
                let d = by_id[id];
                assert!(d.resend_blocked && d.gate != ReviewSendGate::AllowedPreview,
                    "第 {restart} 次: {id} 台账已有记录必须阻止重发, got {:?}/{}", d.gate, d.code);
                assert!(!d.batch_display, "{id} 不得计入 21:30 批次实绩");
            }
            assert_eq!(by_id["r-unk"].gate, ReviewSendGate::NeedsCheck, "未知只核不重发");
            assert!(by_id["r-unk"].must_recheck);
            assert_eq!(by_id["r-manual"].gate, ReviewSendGate::Forbidden);
            assert_eq!(by_id["r-manual"].code, "manual_reply", "人工已回复跳过");
            assert_eq!(by_id["r-fresh"].gate, ReviewSendGate::AllowedPreview, "无台账记录的新评价可拟稿");
            let snapshot: Vec<_> = out.decisions.iter()
                .map(|d| (d.review_id.clone(), d.gate, d.code.clone())).collect();
            if let Some(prev) = &previous {
                assert_eq!(prev, &snapshot, "重复重启后判定不得漂移");
            }
            previous = Some(snapshot);
            doc = serde_json::from_str(&serde_json::to_string(&doc).unwrap()).unwrap();
        }
    }

    /// H51B2：21:30 北京边界——恰踩 21:30 获取的评价进次日，前 1ms 进本批；
    /// 批次触发早于 21:30 不放行；次日补跑错过整批不补发。
    #[test]
    fn beijing_2130_boundary_for_review_time_and_batch_trigger() {
        let tpls = vec![template("tpl-store", ReviewTemplateSource::PlatformTemplate)];
        let (b, c, e) = (batch(), context(), executor());
        let mut before = review("r-before");
        before.created_at = Some(TrustedInstant::platform(NOW - 60_000));
        before.fetched_at = Some(TrustedInstant::trusted_local(NOW - 1));
        let mut at_cut = review("r-at");
        at_cut.created_at = Some(TrustedInstant::platform(NOW - 60_000));
        at_cut.fetched_at = Some(TrustedInstant::trusted_local(NOW));
        let reviews = vec![before, at_cut];
        let mut j = job(&b, &c, &reviews, &tpls, &e);
        j.trusted_clock = Some(TrustedClock::trusted_local(NOW + 60_000));
        j.now_ms = NOW + 60_000;
        let decisions = review_reply_send_gate(&[grant()], &[], &[], &[], &[], &j);
        let by_id: BTreeMap<_, _> = decisions.iter().map(|d| (d.review_id.as_str(), d)).collect();
        assert_eq!(by_id["r-before"].gate, ReviewSendGate::AllowedPreview, "21:29:59.999 获取进本批");
        assert_eq!(by_id["r-at"].code, "next_business_day", "恰踩 21:30 获取进次日");

        let mut early = job(&b, &c, &reviews, &tpls, &e);
        early.trusted_clock = Some(TrustedClock::trusted_local(NOW - 1));
        early.now_ms = NOW - 1;
        let decisions = review_reply_send_gate(&[grant()], &[], &[], &[], &[], &early);
        assert!(decisions.iter().all(|d| d.gate != ReviewSendGate::AllowedPreview && d.code == "batch_not_due"),
            "21:30 前触发不放行");

        let mut missed = job(&b, &c, &reviews, &tpls, &e);
        missed.trusted_clock = Some(TrustedClock::trusted_local(NOW + 86_400_000));
        missed.now_ms = NOW + 86_400_000;
        let decisions = review_reply_send_gate(&[grant()], &[], &[], &[], &[], &missed);
        assert!(decisions.iter().all(|d| d.gate != ReviewSendGate::AllowedPreview && d.code == "missed_batch"),
            "次日补跑错过整批不补发");
    }

}
