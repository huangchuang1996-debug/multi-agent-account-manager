  use super::*;
  use crate::storage::{
    save_store_atomic, ApprovalGrantInput, DecisionBrief, DecisionEntry, DecisionRecord,
    DecisionResult, WorkOrder, WorkOrderSourceKind, WorkOrderStatus,
};

  pub(super) fn make_test_account(provider_id: ProviderId, uuid: &str, alias: &str) -> AccountRecord {
    AccountRecord {
      provider_id,
      uuid: uuid.to_string(),
      alias: alias.to_string(),
      created_at_ms: 1,
      auto_alias: false,
      proxy_url: None,
      proxy_via_relay: false,
      proxy_pool_id: None,
      proxy_pool_node_id: None,
      proxy_session_nonce: None,
      timezone: None,
      avatar_url: None,
      quota_text: None,
      quota_percent: None,
      quota_detail: None,
      auth_state: AuthState::Unknown,
      auth_updated_at_ms: 0,
      cookie_expires_at_ms: None,
      cookie_session_only: false,
      lightweight_chat: false,
      cue_agents: Vec::new(),
      active_cue_agent_uid: None,
    }
  }

  #[tokio::test]
  async fn stale_group_receipt_checkpoint_cannot_overwrite_new_attempt() {
    let temp_dir = std::env::temp_dir().join(format!("maam-receipt-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());
    let key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000201".into(),
    };
    let current = crate::storage::ChatReceiptBinding::new(
      "logical-task-g7",
      &key,
      "group:g-receipt",
      7,
      2,
    );
    let stale = crate::storage::ChatReceiptBinding::new(
      "logical-task-g7",
      &key,
      "group:g-receipt",
      7,
      1,
    );
    assert_ne!(current.receipt_key(), stale.receipt_key());

    let mut task = GroupReplyTask::new("u-receipt", "检查回执", GroupTaskKind::Reply);
    task.receipt_binding = Some(current.clone());
    let message = GroupChatMessage {
      id: "m-receipt".into(),
      role: "assistant".into(),
      sender: Some(key.clone()),
      sender_name: "Muse1".into(),
      content: String::new(),
      created_at_ms: 1,
      status: GroupReplyStatus::Sending,
      targets: vec![key.clone()],
      error: None,
      stage_label: None,
      hop_depth: 0,
      auto_routed_channel: None,
      media: Vec::new(),
      pending_approval: None,
      remote_id: None,
      note_actions: Vec::new(),
      reply_to_id: Some("u-receipt".into()),
      task: Some(Box::new(task)),
    };
    let group = GroupChatRecord {
      id: "g-receipt".into(),
      name: "回执验收".into(),
      members: vec![key.clone()],
      created_at_ms: 1,
      messages: vec![message],
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 3,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 1,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: crate::storage::GroupAutomationConfig::default(),
      persona_configs: Vec::new(),
    };
    mgr.inner.lock().await.store.group_chats.push(group);

    let err = mgr
      .store_group_submission_for_receipt(
        "g-receipt",
        "m-receipt",
        None,
        true,
        Some("旧尝试已提交"),
        &stale,
      )
      .await
      .unwrap_err();
    assert!(err.contains("已过期"));
    {
      let locked = mgr.inner.lock().await;
      let task = locked.store.group_chats[0].messages[0].task.as_ref().unwrap();
      assert!(!task.submission_unconfirmed, "stale P1 checkpoint overwrote P2 state");
      assert_eq!(task.submitted_prompt, None);
    }

    mgr
      .store_group_submission_for_receipt(
        "g-receipt",
        "m-receipt",
        None,
        true,
        Some("新尝试已提交"),
        &current,
      )
      .await
      .unwrap();
    {
      let locked = mgr.inner.lock().await;
      let task = locked.store.group_chats[0].messages[0].task.as_ref().unwrap();
      assert!(task.submission_unconfirmed);
      assert_eq!(task.submitted_prompt.as_deref(), Some("新尝试已提交"));
      assert_eq!(task.receipt_binding.as_ref().unwrap().generation, 7);
      assert_eq!(task.receipt_binding.as_ref().unwrap().attempt, 2);
    }

    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[test]
  fn account_routes_do_not_share_a_web_profile_across_providers() {
    let uuid = Uuid::new_v4().to_string();
    let mut store = AccountsStoreFile::default();
    store.accounts.push(make_test_account(ProviderId::muse(), &uuid, "a"));
    store.accounts.push(make_test_account(ProviderId::dot(), &uuid.to_uppercase(), "b"));
    for account in &store.accounts {
      assert!(SessionManager::resolve_account_effective_proxy(&store, account).is_err());
    }
    store.accounts[1].uuid = Uuid::new_v4().to_string();
    for account in &store.accounts {
      assert!(matches!(SessionManager::resolve_account_effective_proxy(&store, account), Ok(None)));
    }
  }

  #[test]
  fn failed_account_route_is_not_an_unproxied_brain_target() {
    let uuid = Uuid::new_v4().to_string();
    let mut store = AccountsStoreFile::default();
    let mut account = make_test_account(ProviderId::muse(), &uuid, "a");
    account.auth_state = AuthState::Authenticated;
    store.accounts.push(account);
    store.settings.computer_use.local_brain_agent_keys = vec![format!("muse:{uuid}")];
    assert_eq!(SessionManager::resolve_local_brain_targets(&store).len(), 1);
    store.accounts[0].proxy_pool_id = Some(Uuid::new_v4().to_string());
    assert!(SessionManager::resolve_local_brain_targets(&store).is_empty());
  }

  #[tokio::test]
  async fn reorder_accounts_updates_only_target_provider_and_validates() {
    let temp_dir = std::env::temp_dir().join(format!("maam-reorder-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let store_path = temp_dir.join("accounts.json");

    let m1 = "00000000-0000-4000-8000-000000000001";
    let h1 = "00000000-0000-4000-8000-000000000002";
    let m2 = "00000000-0000-4000-8000-000000000003";
    let m3 = "00000000-0000-4000-8000-000000000004";
    let h2 = "00000000-0000-4000-8000-000000000005";

    let initial = AccountsStoreFile {
      version: crate::storage::STORE_VERSION,
      accounts: vec![
        make_test_account(ProviderId::muse(), m1, "m1"),
        make_test_account(ProviderId::hark(), h1, "h1"),
        make_test_account(ProviderId::muse(), m2, "m2"),
        make_test_account(ProviderId::muse(), m3, "m3"),
        make_test_account(ProviderId::hark(), h2, "h2"),
      ],
      last_committed: None,
      pending_cleanup: Vec::new(),
      group_chats: Vec::new(),
      external_agents: Vec::new(),
      cue_direct_chats: Vec::new(),
      proxy_pools: Vec::new(),
      custom_providers: Vec::new(),
      prompt_templates: Vec::new(),
      notes: Vec::new(),
      cloud_account: crate::storage::CloudAccountSession::default(),
      settings: AppSettings::default(),
      team_templates: Vec::new(),
      role_methods: Vec::new(),
      work_orders: Vec::new(),
      tool_registry: Vec::new(),
      gateway_upstreams: Vec::new(),
      team_users: Vec::new(),
      team_audit: Vec::new(),
      prism_members: Vec::new(),
      prism_members_seeded: false,
      decisions: Vec::new(),
        approval_grants: Vec::new(),
        approval_actions: Vec::new(),
        approval_events: Vec::new(),
      home_todos: Vec::new(),
      calendar_events: Vec::new(),
      activity_prefs: Default::default(),
      project_card_prefs: Default::default(),
    };
    save_store_atomic(&store_path, &initial).unwrap();

    let mgr = SessionManager::new(temp_dir.clone());
    let snap = mgr
      .reorder_accounts("muse", vec![m3.to_string(), m1.to_string(), m2.to_string()])
      .await
      .unwrap();
    let aliases: Vec<&str> = snap.accounts.iter().map(|a| a.alias.as_str()).collect();
    assert_eq!(aliases, vec!["m3", "h1", "m1", "m2", "h2"]);

    let reloaded = SessionManager::new(temp_dir.clone()).get_snapshot().await;
    let reloaded_aliases: Vec<&str> = reloaded.accounts.iter().map(|a| a.alias.as_str()).collect();
    assert_eq!(reloaded_aliases, vec!["m3", "h1", "m1", "m2", "h2"]);

    assert!(mgr
      .reorder_accounts("muse", vec![m1.to_string(), m2.to_string()])
      .await
      .is_err());
    assert!(mgr
      .reorder_accounts("muse", vec![m1.to_string(), m1.to_string(), m3.to_string()])
      .await
      .is_err());
    assert!(mgr
      .reorder_accounts("muse", vec![m1.to_string(), h1.to_string(), m3.to_string()])
      .await
      .is_err());

    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[test]
  fn builtin_provider_navigation_policy() {
    let muse = resolve_provider(&ProviderId::muse()).unwrap();
    let google_oauth = Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
    assert_eq!(
      classify_top_level_url(&muse, &google_oauth, false),
      NavigationDecision::ExternalGoogleOAuth
    );
    let http_url = Url::parse("http://muse.ai/").unwrap();
    assert_eq!(
      classify_top_level_url(&muse, &http_url, false),
      NavigationDecision::Deny
    );
    let blob_null = Url::parse("blob:null/12345678-90ab-cdef-1234-567890abcdef").unwrap();
    assert_eq!(
      classify_top_level_url(&muse, &blob_null, false),
      NavigationDecision::AllowBlank
    );
    let space_asset = Url::parse("https://x.s.metaaiusercontent.com/a").unwrap();
    assert_eq!(
      classify_top_level_url(&muse, &space_asset, false),
      NavigationDecision::AllowHttps
    );
    let space_worker = Url::parse("https://app.meta-agents-apps.workers.dev/").unwrap();
    assert_eq!(
      classify_top_level_url(&muse, &space_worker, false),
      NavigationDecision::AllowHttps
    );
  }

  #[tokio::test]
  async fn group_chat_eligibility_and_member_validation() {
    let temp_dir = std::env::temp_dir().join(format!("maam-group-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let store_path = temp_dir.join("accounts.json");

    let valid_uuid = "00000000-0000-4000-8000-000000000101";
    let expired_uuid = "00000000-0000-4000-8000-000000000102";
    let logged_out_uuid = "00000000-0000-4000-8000-000000000103";

    let mut valid_acc = make_test_account(ProviderId::muse(), valid_uuid, "Muse1");
    valid_acc.auth_state = AuthState::Authenticated;
    valid_acc.cookie_expires_at_ms = Some(now_ms() + 86_400_000);

    let mut expired_acc = make_test_account(ProviderId::hark(), expired_uuid, "HarkExpired");
    expired_acc.auth_state = AuthState::Authenticated;
    expired_acc.cookie_expires_at_ms = Some(1_000);

    let mut logged_out_acc = make_test_account(ProviderId::muse(), logged_out_uuid, "Out");
    logged_out_acc.auth_state = AuthState::LoggedOut;

    let initial = AccountsStoreFile {
      version: crate::storage::STORE_VERSION,
      accounts: vec![valid_acc.clone(), expired_acc.clone(), logged_out_acc.clone()],
      last_committed: None,
      pending_cleanup: Vec::new(),
      group_chats: Vec::new(),
      external_agents: Vec::new(),
      cue_direct_chats: Vec::new(),
      proxy_pools: Vec::new(),
      custom_providers: Vec::new(),
      prompt_templates: Vec::new(),
      notes: Vec::new(),
      cloud_account: crate::storage::CloudAccountSession::default(),
      settings: AppSettings::default(),
      team_templates: Vec::new(),
      role_methods: Vec::new(),
      work_orders: Vec::new(),
      tool_registry: Vec::new(),
      gateway_upstreams: Vec::new(),
      team_users: Vec::new(),
      team_audit: Vec::new(),
      prism_members: Vec::new(),
      prism_members_seeded: false,
      decisions: Vec::new(),
        approval_grants: Vec::new(),
        approval_actions: Vec::new(),
        approval_events: Vec::new(),
      home_todos: Vec::new(),
      calendar_events: Vec::new(),
      activity_prefs: Default::default(),
      project_card_prefs: Default::default(),
    };
    save_store_atomic(&store_path, &initial).unwrap();

    let mgr = SessionManager::new(temp_dir.clone());
    let locked = mgr.inner.lock().await;
    let valid_key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: valid_uuid.to_string(),
    };
    let expired_key = AccountKey {
      provider_id: ProviderId::hark(),
      uuid: expired_uuid.to_string(),
    };
    let out_key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: logged_out_uuid.to_string(),
    };

    let deduped = SessionManager::normalize_group_members(
      &locked,
      vec![valid_key.clone(), valid_key.clone()],
      None,
    )
    .unwrap();
    assert_eq!(deduped, vec![valid_key]);
    assert!(SessionManager::normalize_group_members(&locked, vec![expired_key], None).is_err());
    assert!(SessionManager::normalize_group_members(&locked, vec![out_key], None).is_err());
    assert!(SessionManager::normalize_group_members(&locked, vec![], None).is_err());

    drop(locked);
    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[test]
  fn parse_at_mentions_resolves_order_longest_match_and_all() {
    let k1 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000001".to_string(),
    };
    let k2 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000002".to_string(),
    };
    let k3 = AccountKey {
      provider_id: ProviderId::hark(),
      uuid: "00000000-0000-4000-8000-000000000003".to_string(),
    };
    let members = vec![
      (k1.clone(), "m1".to_string()),
      (k2.clone(), "m10".to_string()),
      (k3.clone(), "小脑袋".to_string()),
    ];

    assert_eq!(
      SessionManager::parse_at_mentions("test @m10 请和 @小脑袋帮我看看 @m1 @m10", &members),
      (false, vec![k2.clone(), k3.clone(), k1.clone()])
    );
    assert_eq!(
      SessionManager::parse_at_mentions("email test@m1.com 不应触发", &members),
      (false, vec![])
    );
    assert_eq!(
      SessionManager::parse_at_mentions("请 @全体成员 给出结论", &members),
      (true, vec![])
    );
    assert_eq!(
      SessionManager::parse_at_mentions("@all 总结", &members),
      (true, vec![])
    );

    let dup_muse = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000004".to_string(),
    };
    let dup_cue = AccountKey {
      provider_id: ProviderId::cue(),
      uuid: "00000000-0000-4000-8000-000000000005".to_string(),
    };
    let dup_members = vec![
      (dup_muse.clone(), "same@gmail.com".to_string()),
      (dup_cue.clone(), "same@gmail.com".to_string()),
    ];
    assert_eq!(
      SessionManager::parse_at_mentions("@same@gmail.com(Cue) 你好", &dup_members),
      (false, vec![dup_cue.clone()])
    );
    assert_eq!(
      SessionManager::strip_routing_mentions("@same@gmail.com(Cue) 你好", &dup_members),
      "你好"
    );

    let m1 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "aa112233-0000-4000-8000-000000000001".to_string(),
    };
    let m2 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "bb445566-0000-4000-8000-000000000002".to_string(),
    };
    let same_provider_members = vec![
      (m1.clone(), "work@gmail.com".to_string()),
      (m2.clone(), "work@gmail.com".to_string()),
    ];
    let tok2 = SessionManager::format_disambiguated_member_mention_token(
      &m2,
      "work@gmail.com",
      &same_provider_members,
    );
    assert_eq!(tok2, "work@gmail.com(Muse#bb4455)");
    assert_eq!(
      SessionManager::parse_at_mentions(&format!("请 @{tok2} 执行任务"), &same_provider_members),
      (false, vec![m2.clone()])
    );
    assert_eq!(
      SessionManager::select_a2a_relay_targets(
        &format!("已完成，下一步交给 @{tok2} 复核"),
        &m1,
        &same_provider_members,
        &[],
        2,
        false,
        3,
      ),
      vec![m2]
    );
  }

  #[test]
  fn group_user_wire_prompt_preserves_user_text_and_filters_generated_system_boundary() {
    let user_text = "  用户原文第一行\n第二行保持原样  ";
    assert_eq!(
      super::group_execution::compose_group_user_wire_prompt(user_text, &[]),
      user_text
    );

    let doc_block = format!(
      "{}\n{}",
      crate::context_guard::BOUNDARY,
      crate::context_guard::reference("附件文档内容", "table.csv\n甲,乙")
    );
    let notes = "[用户附件: image.png (image/png, 10 bytes)]".to_string();
    let wire = super::group_execution::compose_group_user_wire_prompt(
      "请总结附件",
      &[doc_block, notes],
    );
    assert!(wire.starts_with("请总结附件\n\n【只读资料 · 附件文档内容】"));
    assert!(wire.contains("[用户附件: image.png"));
    assert!(!wire.contains(crate::context_guard::BOUNDARY));
  }

  #[test]
  fn group_plain_wire_preserves_required_role_context_with_host_provenance() {
    let system = format!(
      "[回答视角偏好]\n请重点从「审计」视角进行分析与解答。\n\n{}",
      crate::context_guard::BOUNDARY
    );
    let plan = super::group_execution::plan_group_plain_system_section(&system);
    let preamble = match plan {
      super::group_execution::GroupPlainSystemPlan::Preserve(preamble) => preamble,
      other => panic!("必要角色上下文必须保留，实际为 {other:?}"),
    };
    assert!(preamble.starts_with("[本轮协作上下文]"));
    assert!(preamble.contains("以下由宿主应用"));
    assert!(preamble.contains("不代表用户追加授权"));
    assert!(preamble.contains("请重点从「审计」视角"));
    assert!(!preamble.contains(crate::context_guard::BOUNDARY));

    let wire = super::group_execution::compose_group_plain_wire_prompt(
      &super::group_execution::GroupPlainSystemPlan::Preserve(preamble),
      "请评审",
      &[],
    )
    .unwrap();
    assert!(wire.starts_with("[本轮协作上下文]"));
    assert!(wire.ends_with("请评审"));
    assert!(!wire.contains(crate::context_guard::BOUNDARY));
  }

  #[test]
  fn group_desktop_route_seat_vm_designated_device_and_unrelated_negative_instruction() {
    let remote_hosts = vec![
      (
        "dev-mac-02".to_string(),
        "五店机".to_string(),
        "macOS".to_string(),
      ),
      (
        "dev-win-01".to_string(),
        "客服 Windows".to_string(),
        "Windows".to_string(),
      ),
    ];

    assert_eq!(
      super::group_chat::classify_group_desktop_route_intent("用本席 VM 查云 02", &remote_hosts),
      super::group_chat::GroupDesktopRouteIntent::OwnVm,
      "本席 VM 是成员自己的座机环境，不应路由到宿主机桌面协议"
    );
    assert_eq!(
      super::group_chat::classify_group_desktop_route_intent("各自 VM 查云 02", &remote_hosts),
      super::group_chat::GroupDesktopRouteIntent::OwnVm,
      "各自 VM 也不应被宿主机桌面协议接管"
    );
    assert_eq!(
      super::group_chat::classify_group_desktop_route_intent(
        "用五店机查云 02；不要复述背景",
        &remote_hosts
      ),
      super::group_chat::GroupDesktopRouteIntent::SpecifiedDevice,
      "无关否定指令不得取消 group_chat 已识别的指定设备路由"
    );
    assert_eq!(
      super::group_chat::classify_group_desktop_route_intent("今天谁值班", &remote_hosts),
      super::group_chat::GroupDesktopRouteIntent::Discussion,
      "普通聊天不得进入桌面路由"
    );

    let desktop = "[电脑控制协议]\n当前可操控的在线电脑设备：\n- 五店机（macOS）";
    let system = format!("{desktop}\n\n{}", crate::context_guard::BOUNDARY);
    let scoped_plan = super::group_execution::plan_group_plain_system_section(&system);
    let preamble = match scoped_plan {
      super::group_execution::GroupPlainSystemPlan::Preserve(preamble) => preamble,
      other => panic!("group_chat 已门控的桌面能力必须保留，实际为 {other:?}"),
    };
    assert!(preamble.contains("[电脑控制协议]"));
    assert!(preamble.contains("五店机"));
    assert!(preamble.contains("不代表用户追加授权"));
    assert!(!preamble.contains(crate::context_guard::BOUNDARY));

    let wire = super::group_execution::compose_group_plain_wire_prompt(
      &super::group_execution::GroupPlainSystemPlan::Preserve(preamble),
      "用五店机查云 02；不要复述背景",
      &[],
    )
    .unwrap();
    let protocol_pos = wire.find("[电脑控制协议]").unwrap();
    let user_pos = wire.find("用五店机查云 02；不要复述背景").unwrap();
    assert!(protocol_pos < user_pos);
    assert!(wire.contains("不要复述背景"), "无关否定指令本身必须作为用户要求保留");
  }

  #[test]
  fn group_plain_wire_rejects_unavailable_specified_device_without_silent_send() {
    let system = format!(
      "{}\n\n{}",
      super::group_chat::GROUP_DESKTOP_UNAVAILABLE_SECTION,
      crate::context_guard::BOUNDARY
    );
    let missing_plan = super::group_execution::plan_group_plain_system_section(&system);
    let missing_error = match missing_plan {
      super::group_execution::GroupPlainSystemPlan::Unsupported(error) => error,
      other => panic!("指定设备缺少 scoped 能力时必须 unsupported，实际为 {other:?}"),
    };
    assert!(missing_error.contains("本轮明确请求电脑/设备操作"));
    assert!(missing_error.contains("已停止发送"));

    let clarification_system = format!(
      "{}\n\n{}",
      super::group_chat::GROUP_DESKTOP_CLARIFICATION_SECTION,
      crate::context_guard::BOUNDARY
    );
    let clarification_plan = super::group_execution::plan_group_plain_system_section(&clarification_system);
    match clarification_plan {
      super::group_execution::GroupPlainSystemPlan::Preserve(preamble) => {
        assert!(preamble.contains("[电脑目标待澄清]"));
        assert!(!preamble.contains("[电脑控制协议]"));
      }
      other => panic!("目标不明提示必须保留给成员，实际为 {other:?}"),
    }

    let empty_plan = super::group_execution::plan_group_plain_system_section(crate::context_guard::BOUNDARY);
    assert_eq!(
      empty_plan,
      super::group_execution::GroupPlainSystemPlan::UserOnly,
      "普通聊天或本席 VM 未注入桌面协议时应保持用户原文通道"
    );
  }

  #[cfg(desktop)]
  #[tokio::test]
  async fn group_turn_prompt_differential_sync_relay_and_rename() {
    let temp_dir = std::env::temp_dir().join(format!("maam-group-prompt-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let store_path = temp_dir.join("accounts.json");

    let u1 = "00000000-0000-4000-8000-000000000201";
    let u2 = "00000000-0000-4000-8000-000000000202";
    let u_removed = "00000000-0000-4000-8000-000000000203";

    let mut a1 = make_test_account(ProviderId::muse(), u1, "架构师-小明");
    a1.auth_state = AuthState::Authenticated;
    let mut a2 = make_test_account(ProviderId::hark(), u2, "代码审查-小红");
    a2.auth_state = AuthState::Authenticated;

    let k1 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: u1.to_string(),
    };
    let k2 = AccountKey {
      provider_id: ProviderId::hark(),
      uuid: u2.to_string(),
    };
    let k_removed = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: u_removed.to_string(),
    };

    let group_id = "grp-prompt-1".to_string();
    let group = GroupChatRecord {
      id: group_id.clone(),
      name: "架构评审群".to_string(),
      members: vec![k1.clone(), k2.clone()],
      created_at_ms: 100,
      shared_context: "核心约束：低内存，禁止写注释".to_string(),
      shared_skills: vec![
        GroupSharedSkill {
          id: "sk1".to_string(),
          name: "简洁输出".to_string(),
          description: String::new(),
          content: "只输出结论与风险".to_string(),
          enabled: true,
        },
        GroupSharedSkill {
          id: "sk2".to_string(),
          name: "已禁用".to_string(),
          description: String::new(),
          content: "不应注入此条技能".to_string(),
          enabled: false,
        },
      ],
      member_roles: vec![GroupMemberRole {
        member: k2.clone(),
        role: "审查并发与边界条件".to_string(),
        cue_agent_uid: None,
        work_note: "个人长期工作笔记：优先核对锁顺序".to_string(),
        work_note_updated_at_ms: 100,
      }],
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 2,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 3,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      messages: vec![
        GroupChatMessage {
          id: "msg-old-removed".to_string(),
          role: "assistant".to_string(),
          sender: Some(k_removed),
          sender_name: "离职成员-旧名".to_string(),
          content: "历史保留正文内容".to_string(),
          created_at_ms: 90,
          status: GroupReplyStatus::Done,
          targets: Vec::new(),
          error: None,
          stage_label: None,
          hop_depth: 0,
          auto_routed_channel: None,
          media: Vec::new(),
          pending_approval: None,
          remote_id: None,
          note_actions: Vec::new(),
          reply_to_id: None,
          task: None,
        },
        GroupChatMessage {
          id: "msg-u-1".to_string(),
          role: "user".to_string(),
          sender: None,
          sender_name: "我".to_string(),
          content: "@架构师-小明 @代码审查-小红 请评审".to_string(),
          created_at_ms: 100,
          status: GroupReplyStatus::Done,
          targets: vec![k1.clone(), k2.clone()],
          error: None,
          stage_label: None,
          hop_depth: 0,
          auto_routed_channel: None,
          media: Vec::new(),
          pending_approval: None,
          remote_id: None,
          note_actions: Vec::new(),
          reply_to_id: None,
          task: None,
        },
        GroupChatMessage {
          id: "msg-a-1".to_string(),
          role: "assistant".to_string(),
          sender: Some(k1.clone()),
          sender_name: "架构师-小明".to_string(),
          content: "建议保持上限 2 并发以控制内存".to_string(),
          created_at_ms: 101,
          status: GroupReplyStatus::Done,
          targets: Vec::new(),
          error: None,
          stage_label: None,
          hop_depth: 0,
          auto_routed_channel: None,
          media: Vec::new(),
          pending_approval: None,
          remote_id: None,
          note_actions: Vec::new(),
          reply_to_id: None,
          task: None,
        },
        GroupChatMessage {
          id: "msg-a-2".to_string(),
          role: "assistant".to_string(),
          sender: Some(k2.clone()),
          sender_name: "代码审查-小红".to_string(),
          content: String::new(),
          created_at_ms: 102,
          status: GroupReplyStatus::Queued,
          targets: Vec::new(),
          error: None,
          stage_label: None,
          hop_depth: 0,
          auto_routed_channel: None,
          media: Vec::new(),
          pending_approval: None,
          remote_id: None,
          note_actions: Vec::new(),
          reply_to_id: None,
          task: None,
        },
      ],
    persona_configs: Vec::new(),
    };

    let initial = AccountsStoreFile {
      version: crate::storage::STORE_VERSION,
      accounts: vec![a1, a2],
      last_committed: None,
      pending_cleanup: Vec::new(),
      group_chats: vec![group],
      external_agents: Vec::new(),
      cue_direct_chats: Vec::new(),
      proxy_pools: Vec::new(),
      custom_providers: Vec::new(),
      prompt_templates: Vec::new(),
      notes: Vec::new(),
      cloud_account: crate::storage::CloudAccountSession::default(),
      settings: AppSettings::default(),
      team_templates: Vec::new(),
      role_methods: Vec::new(),
      work_orders: Vec::new(),
      tool_registry: Vec::new(),
      gateway_upstreams: Vec::new(),
      team_users: Vec::new(),
      team_audit: Vec::new(),
      prism_members: Vec::new(),
      prism_members_seeded: false,
      decisions: Vec::new(),
        approval_grants: Vec::new(),
        approval_actions: Vec::new(),
        approval_events: Vec::new(),
      home_todos: Vec::new(),
      calendar_events: Vec::new(),
      activity_prefs: Default::default(),
      project_card_prefs: Default::default(),
    };
    save_store_atomic(&store_path, &initial).unwrap();

    let mgr = SessionManager::new(temp_dir.clone());

    let (sys1, user1, p1, fp1, delivered_ids) = mgr
      .build_turn_prompt_for_member(
        &group_id,
        &k2,
        11,
        "msg-a-2",
        "msg-u-1",
        "@架构师-小明 @代码审查-小红 请评审",
        None,
        0,
      )
      .await
      .unwrap();
    assert!(p1.contains("请侧重从「审查并发与边界条件」视角回答。"));
    assert!(p1.contains("【只读资料 · 参考背景】\n核心约束：低内存，禁止写注释"));
    assert!(p1.contains("回答要求：\n- 《简洁输出》：只输出结论与风险"));
    assert!(!p1.contains("不应注入此条技能"));
    assert!(!p1.contains("[上文纪要]"));
    assert!(user1.ends_with("请评审"));
    assert!(!user1.contains("问题：\n请评审"));
    assert!(!user1.contains("[当前问题]"));
    assert!(!user1.contains("请侧重从「审查并发与边界条件」视角回答。"));
    assert!(!user1.contains("回答要求："));
    assert!(sys1.contains("请侧重从「审查并发与边界条件」视角回答。"));
    assert!(sys1.contains("回答要求："));
    assert!(!p1.contains("@架构师-小明"));
    assert!(!p1.contains("协同"));
    assert!(!p1.contains("分工"));

    let email_members = vec![
      (k1.clone(), "alice@example.com".to_string()),
      (k2.clone(), "bob@example.com".to_string()),
    ];
    let stripped = SessionManager::strip_routing_mentions(
      "@alice@example.com @bob@example.com 帮我分析一下市面上有哪些渠道可以免费试用该模型",
      &email_members,
    );
    assert_eq!(stripped, "帮我分析一下市面上有哪些渠道可以免费试用该模型");
    assert_eq!(SessionManager::sanitize_history_assistant_text("仍在发送中\n空闲中"), None);
    assert_eq!(
      SessionManager::sanitize_history_assistant_text("我不和其他账号的助手一起协作分工，但直接找我能查资料"),
      Some("直接找我能查资料".to_string())
    );

    {
      let mut locked = mgr.inner.lock().await;
      locked
        .group_context_synced
        .insert((group_id.clone(), k2.clone()), (11, fp1));
      locked
        .group_member_context_ids
        .insert((group_id.clone(), k2.clone()), delivered_ids.into_iter().collect());
    }
    let (_, _, p2, fp2, _) = mgr
      .build_turn_prompt_for_member(&group_id, &k2, 11, "msg-a-2", "msg-u-1", "继续确认", None, 0)
      .await
      .unwrap();
    assert_eq!(fp1, fp2);
    assert_eq!(p2, "继续确认");

    let (_, _, p3, _, _) = mgr
      .build_turn_prompt_for_member(&group_id, &k2, 22, "msg-a-2", "msg-u-1", "重连后继续", None, 0)
      .await
      .unwrap();
    assert!(p3.contains("【只读资料 · 参考背景】\n核心约束：低内存，禁止写注释"));

    let new_skill = vec![GroupSharedSkill {
      id: "sk1".to_string(),
      name: "简洁输出".to_string(),
      description: String::new(),
      content: "只输出结论与风险".to_string(),
      enabled: true,
    }];
    let new_roles = vec![GroupMemberRole {
      member: k2.clone(),
      role: "审查并发与边界条件".to_string(),
      cue_agent_uid: None,
      work_note: String::new(),
      work_note_updated_at_ms: 0,
    }];
    mgr
      .update_group_knowledge(
        group_id.clone(),
        "新上下文：已通过压力测试".to_string(),
        new_skill,
        new_roles,
      )
      .await
      .unwrap();
    let (_, _, p4, _, _) = mgr
      .build_turn_prompt_for_member(&group_id, &k2, 11, "msg-a-2", "msg-u-1", "检查新上下文", None, 0)
      .await
      .unwrap();
    assert!(p4.contains("【只读资料 · 参考背景】\n新上下文：已通过压力测试"));

    {
      let mut locked = mgr.inner.lock().await;
      locked.store.accounts[0].alias = "资深架构-大明".to_string();
    }
    let (sys5, user5, p5, _, _) = mgr
      .build_turn_prompt_for_member(
        &group_id,
        &k2,
        11,
        "msg-a-2",
        "msg-u-1",
        "复核备注同步",
        Some("请做交叉评审"),
        0,
      )
      .await
      .unwrap();
    assert!(p5.contains("[阶段要求]\n请做交叉评审"));
    assert!(p5.contains("【只读资料 · 背景资料】\n新上下文：已通过压力测试"));
    assert!(user5.ends_with("复核备注同步"));
    assert!(!user5.contains("[当前问题]"));
    assert!(!user5.contains("不要复述上方方括号标题"));
    assert!(sys5.contains(crate::context_guard::BOUNDARY));
    assert!(p5.contains("- 资深架构-大明: 建议保持上限 2 并发以控制内存"));
    assert!(!p5.contains("历史保留正文内容"));

    let (_, _, p5_muse, _, _) = mgr
      .build_turn_prompt_for_member(
        &group_id,
        &k1,
        11,
        "msg-a-2",
        "msg-u-1",
        "复核备注同步",
        Some("请做交叉评审"),
        0,
      )
      .await
      .unwrap();
    assert!(p5_muse.contains("- 资深架构-大明: 建议保持上限 2 并发以控制内存"));
    assert!(!p5_muse.contains("历史保留正文内容"));

    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[cfg(desktop)]
  #[tokio::test]
  async fn hybrid_external_agents_a2a_anti_loop_and_thread_bindings() {
    let temp_dir = std::env::temp_dir().join(format!("maam-hybrid-group-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());

    let api_snap = mgr
      .upsert_external_agent(
        None,
        ExternalAgentKind::OpenaiApi,
        "DeepSeek-API".to_string(),
        "https://api.deepseek.com/v1".to_string(),
        "sk-demo".to_string(),
        "deepseek-chat".to_string(),
        String::new(),
        vec![],
        None,
        Some("deepseek".to_string()),
        Some(false),
        Some(false),
      )
      .await
      .expect("create api agent");
    assert_eq!(api_snap.external_agents.len(), 1);
    let api_key = api_snap.external_agents[0].account_key();

    let cli_snap = mgr
      .upsert_external_agent(
        None,
        ExternalAgentKind::LocalCli,
        "ClaudeCLI".to_string(),
        String::new(),
        String::new(),
        String::new(),
        "claude".to_string(),
        vec!["-p".to_string()],
        None,
        None,
        None,
        None,
      )
      .await
      .expect("create cli agent");
    assert_eq!(cli_snap.external_agents.len(), 2);
    let cli_key = cli_snap.external_agents[1].account_key();

    let k3 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000333".to_string(),
    };
    let members = vec![
      (api_key.clone(), "DeepSeek-API".to_string()),
      (cli_key.clone(), "ClaudeCLI".to_string()),
      (k3.clone(), "Muse-C".to_string()),
    ];
    let picked = SessionManager::select_a2a_relay_targets(
      "我先给出初稿，请 @DeepSeek-API 自查无意义，请 @ClaudeCLI 复核，也可问 @Muse-C",
      &api_key,
      &members,
      &[api_key.clone()],
      2,
      false,
      3,
    );
    assert_eq!(picked, vec![cli_key.clone(), k3.clone()]);

    let visited_blocked = SessionManager::select_a2a_relay_targets(
      "再交回 @DeepSeek-API 或 @ClaudeCLI",
      &k3,
      &members,
      &[api_key.clone(), cli_key.clone(), k3.clone()],
      2,
      false,
      3,
    );
    assert!(visited_blocked.is_empty());

    let visited_returned = SessionManager::select_a2a_relay_targets(
      "退回给 @DeepSeek-API 修改",
      &k3,
      &members,
      &[api_key.clone(), cli_key.clone(), k3.clone()],
      2,
      true,
      2,
    );
    assert_eq!(visited_returned, vec![api_key.clone()]);

    let return_capped = SessionManager::select_a2a_relay_targets(
      "再次退回 @DeepSeek-API",
      &k3,
      &members,
      &[api_key.clone(), api_key.clone(), cli_key.clone(), k3.clone()],
      2,
      true,
      2,
    );
    assert!(return_capped.is_empty());

    let mut acc = make_test_account(ProviderId::muse(), &k3.uuid, "Muse-C");
    acc.auth_state = AuthState::Authenticated;
    {
      let mut locked = mgr.inner.lock().await;
      locked.store.accounts.push(acc);
      locked.store.group_chats.push(GroupChatRecord {
        id: "g-hybrid-1".to_string(),
        name: "混合群".to_string(),
        members: vec![api_key.clone(), cli_key.clone(), k3.clone()],
        created_at_ms: 1,
        messages: vec![],
        shared_context: "背景约束：低功耗".to_string(),
        shared_skills: vec![],
        member_roles: vec![],
        workflow_mode: GroupWorkflowMode::A2aRelay,
        max_relay_hops: 2,
        commander: None,
        thread_bindings: vec![GroupThreadBinding {
          member: k3.clone(),
          thread_url: "https://muse.ai/c/bound-1".to_string(),
          updated_at_ms: 1,
        }],
        cross_member_context: true,
        allow_relay_return: true,
        max_revisits_per_member: 3,
        task_cards: Vec::new(),
        relay_templates: Vec::new(),
        automation: Default::default(),
        persona_configs: Vec::new(),
      });
    }

    let (sys, usr, full, _, _) = mgr
      .build_turn_prompt_for_member("g-hybrid-1", &api_key, 0, "m1", "u1", "开始评审", None, 0)
      .await
      .unwrap();
    assert!(!sys.contains("低功耗"));
    assert!(usr.contains("【只读资料 · 背景资料】\n背景约束：低功耗"));
    assert!(usr.contains("[接力标记说明]"));
    assert!(full.contains("ClaudeCLI"));

    let wf_snap = mgr
      .update_group_workflow("g-hybrid-1".to_string(), GroupWorkflowMode::Review, 3, None, None, None, None)
      .await
      .unwrap();
    assert_eq!(wf_snap.group_chats[0].workflow_mode, GroupWorkflowMode::Review);
    assert_eq!(wf_snap.group_chats[0].max_relay_hops, 3);

    let reset_snap = mgr
      .reset_group_thread_binding("g-hybrid-1".to_string(), k3.clone())
      .await
      .unwrap();
    assert!(reset_snap.group_chats[0].thread_bindings.is_empty());

    let del_snap = mgr.delete_external_agent(api_key.uuid).await.unwrap();
    assert_eq!(del_snap.external_agents.len(), 1);
    assert!(!del_snap.group_chats[0].members.iter().any(|m| m.provider_id.is_api()));

    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[tokio::test]
  async fn evaluate_account_quota_handles_muse_extra_hark_caps_and_remaining_fallback() {
    let sanitized = SessionManager::sanitize_shared_context_for_prompt(
      "核心约束：低内存\n[本轮结论汇总 · 可以帮我做什么]\n- a@gmail.com: 回复一\n- b@x.com: 回复二\n- 备注: 保留",
    );
    assert_eq!(
      sanitized,
      "核心约束：低内存\n已有结论（议题：可以帮我做什么）\n- 观点1: 回复一\n- 观点2: 回复二\n- 备注: 保留"
    );
    let mut muse_healthy = make_test_account(
      ProviderId::muse(),
      "00000000-0000-4000-8000-000000000401",
      "Muse-Healthy",
    );
    muse_healthy.quota_detail = Some(QuotaDetail {
      plan_label: "5小时".to_string(),
      plan_value: "剩余 80%".to_string(),
      plan_subtext: None,
      plan_used_percent: Some(20),
      extra_label: None,
      extra_value: None,
      extra_subtext: None,
      extra_used_percent: None,
    });
    let eval_healthy = evaluate_account_quota(&muse_healthy);
    assert!(!eval_healthy.depleted);
    assert!(eval_healthy.sticky_ok);
    assert_eq!(eval_healthy.tier, 0);
    assert_eq!(eval_healthy.effective_used_pct, 20);

    let mut muse_using_extra = make_test_account(
      ProviderId::muse(),
      "00000000-0000-4000-8000-000000000402",
      "Muse-Extra",
    );
    muse_using_extra.quota_detail = Some(QuotaDetail {
      plan_label: "5小时".to_string(),
      plan_value: "用尽".to_string(),
      plan_subtext: None,
      plan_used_percent: Some(100),
      extra_label: Some("额外".to_string()),
      extra_value: Some("剩余 70%".to_string()),
      extra_subtext: None,
      extra_used_percent: Some(30),
    });
    let eval_extra = evaluate_account_quota(&muse_using_extra);
    assert!(!eval_extra.depleted);
    assert_eq!(eval_extra.tier, 1);
    assert_eq!(eval_extra.effective_used_pct, 30);

    let mut hark_monthly_full = make_test_account(
      ProviderId::hark(),
      "00000000-0000-4000-8000-000000000403",
      "Hark-MonthFull",
    );
    hark_monthly_full.quota_detail = Some(QuotaDetail {
      plan_label: "每日".to_string(),
      plan_value: "剩余 90%".to_string(),
      plan_subtext: None,
      plan_used_percent: Some(10),
      extra_label: Some("月上限".to_string()),
      extra_value: Some("已满".to_string()),
      extra_subtext: None,
      extra_used_percent: Some(100),
    });
    let eval_hark = evaluate_account_quota(&hark_monthly_full);
    assert!(eval_hark.depleted);
    assert!(!eval_hark.sticky_ok);

    let mut rem_fallback = make_test_account(
      ProviderId::muse(),
      "00000000-0000-4000-8000-000000000404",
      "Muse-RemFallback",
    );
    rem_fallback.quota_percent = Some(10);
    let eval_rem = evaluate_account_quota(&rem_fallback);
    assert!(!eval_rem.depleted);
    assert!(!eval_rem.sticky_ok);
    assert_eq!(eval_rem.effective_used_pct, 90);
    assert_eq!(eval_rem.tier, 1);
  }

  #[tokio::test]
  async fn auto_channel_routing_sticky_quota_switch_cooldown_and_failover() {
    let temp_dir = std::env::temp_dir().join(format!("maam-auto-route-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());

    let k1 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000501".to_string(),
    };
    let k2 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000502".to_string(),
    };
    let k3 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000503".to_string(),
    };

    let mut a1 = make_test_account(ProviderId::muse(), &k1.uuid, "Muse-1");
    a1.auth_state = AuthState::Authenticated;
    a1.quota_percent = Some(60); // 40% used
    let mut a2 = make_test_account(ProviderId::muse(), &k2.uuid, "Muse-2");
    a2.auth_state = AuthState::Authenticated;
    a2.quota_percent = Some(90); // 10% used (highest remaining)
    let mut a3 = make_test_account(ProviderId::muse(), &k3.uuid, "Muse-3");
    a3.auth_state = AuthState::Authenticated;
    a3.quota_percent = Some(0); // depleted

    let mut locked = mgr.inner.lock().await;
    locked.store.accounts = vec![a1, a2, a3];
    locked.store.group_chats.push(GroupChatRecord {
      id: "g-auto-1".to_string(),
      name: "自动轮换群".to_string(),
      members: vec![k1.clone(), k2.clone(), k3.clone()],
      created_at_ms: 1,
      messages: Vec::new(),
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 2,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 3,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      persona_configs: Vec::new(),
    });
    let eligible = SessionManager::collect_group_eligible_members_locked(&locked, 0);

    // 首次选择剩余额度最高的 Muse-2
    let (picked1, _) = SessionManager::select_auto_channel_account_locked(
      &locked,
      "g-auto-1",
      &ProviderId::muse(),
      &eligible,
      &[],
      1_000,
    )
    .unwrap();
    assert_eq!(picked1, k2);

    // 粘性复用：即使 Muse-2 用量涨到 70%（仍 <85%），且 Muse-1 更空闲，仍继续粘性复用 Muse-2
    locked
      .group_channel_last_account
      .insert(("g-auto-1".to_string(), ProviderId::muse()), k2.clone());
    locked.store.accounts[1].quota_percent = Some(30); // 70% used
    let (picked_sticky, _) = SessionManager::select_auto_channel_account_locked(
      &locked,
      "g-auto-1",
      &ProviderId::muse(),
      &eligible,
      &[],
      2_000,
    )
    .unwrap();
    assert_eq!(picked_sticky, k2);

    // 阈值切换：Muse-2 用量 >=85% 后自动切换到剩余最多的 Muse-1
    locked.store.accounts[1].quota_percent = Some(10); // 90% used
    let (picked_switch, _) = SessionManager::select_auto_channel_account_locked(
      &locked,
      "g-auto-1",
      &ProviderId::muse(),
      &eligible,
      &[],
      3_000,
    )
    .unwrap();
    assert_eq!(picked_switch, k1);

    // 冷却与故障转移排除：Muse-1 进入冷却后，即使 Muse-2 偏低也优先于冷却中的 Muse-1；且耗尽的 Muse-3 不会被选到
    locked
      .account_cooldown_until_ms
      .insert(k1.clone(), 50_000);
    let (picked_cooldown_avoid, _) = SessionManager::select_auto_channel_account_locked(
      &locked,
      "g-auto-1",
      &ProviderId::muse(),
      &eligible,
      &[],
      4_000,
    )
    .unwrap();
    assert_eq!(picked_cooldown_avoid, k2);

    // 仅剩耗尽账号时返回清晰错误
    let err = SessionManager::select_auto_channel_account_locked(
      &locked,
      "g-auto-1",
      &ProviderId::muse(),
      &eligible,
      &[k1, k2],
      5_000,
    )
    .unwrap_err();
    assert!(err.contains("耗尽") || err.contains("待授权"));

    drop(locked);
    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[tokio::test]
  async fn resolve_group_dispatch_targets_enforces_same_channel_mutual_exclusion() {
    let temp_dir = std::env::temp_dir().join(format!("maam-auto-mutex-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());

    let m1 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000601".to_string(),
    };
    let m2 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000602".to_string(),
    };
    let h1 = AccountKey {
      provider_id: ProviderId::hark(),
      uuid: "00000000-0000-4000-8000-000000000603".to_string(),
    };
    let h2 = AccountKey {
      provider_id: ProviderId::hark(),
      uuid: "00000000-0000-4000-8000-000000000604".to_string(),
    };

    let mut am1 = make_test_account(ProviderId::muse(), &m1.uuid, "Muse1");
    am1.auth_state = AuthState::Authenticated;
    am1.quota_percent = Some(50);
    let mut am2 = make_test_account(ProviderId::muse(), &m2.uuid, "Muse2");
    am2.auth_state = AuthState::Authenticated;
    am2.quota_percent = Some(90);
    let mut ah1 = make_test_account(ProviderId::hark(), &h1.uuid, "Hark1");
    ah1.auth_state = AuthState::Authenticated;
    ah1.quota_percent = Some(20);
    let mut ah2 = make_test_account(ProviderId::hark(), &h2.uuid, "Hark2");
    ah2.auth_state = AuthState::Authenticated;
    ah2.quota_percent = Some(80);

    let mut locked = mgr.inner.lock().await;
    locked.store.accounts = vec![am1, am2, ah1, ah2];
    locked.store.group_chats.push(GroupChatRecord {
      id: "g-mutex-1".to_string(),
      name: "互斥测试群".to_string(),
      members: vec![m1.clone(), m2.clone(), h1.clone(), h2.clone()],
      created_at_ms: 1,
      messages: Vec::new(),
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 2,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 3,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      persona_configs: Vec::new(),
    });
    let eligible = SessionManager::collect_group_eligible_members_locked(&locked, 0);

    // 显式点名 @Muse1 + 同时传 auto_channels=["muse", "hark"]：
    // Muse 渠道与 @Muse1 互斥被过滤；跨渠道的 Hark 自动按最高剩余额度选中 Hark2
    let routed = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-mutex-1",
      "@Muse1 请看下",
      &eligible,
      Some(vec![m2.clone()]),
      Some(vec!["muse".to_string(), "hark".to_string()]),
      10_000,
    )
    .unwrap();
    assert_eq!(routed.len(), 2);
    assert_eq!(routed[0].0, m1);
    assert_eq!(routed[0].2, None);
    assert_eq!(routed[1].0, h2);
    assert_eq!(routed[1].2, Some(ProviderId::hark()));

    // 无正文 @，仅传 target_members=[Muse1] + auto_channels=["muse", "hark"]
    let routed_chip = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-mutex-1",
      "对比这两种实现",
      &eligible,
      Some(vec![m1.clone()]),
      Some(vec!["muse".to_string(), "hark".to_string()]),
      11_000,
    )
    .unwrap();
    assert_eq!(routed_chip.len(), 2);
    assert_eq!(routed_chip[0].0, m1);
    assert_eq!(routed_chip[0].2, None);
    assert_eq!(routed_chip[1].0, h2);
    assert_eq!(routed_chip[1].2, Some(ProviderId::hark()));

    drop(locked);
    let _ = std::fs::remove_dir_all(&temp_dir);
  }


  #[tokio::test]
  async fn cloud_targeting_routes_member_once_and_everyone_to_nine_seats() {
    let temp_dir = std::env::temp_dir().join(format!("maam-cloud-targeting-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());

    let keys: Vec<AccountKey> = (1..=9)
      .map(|seat| AccountKey {
        provider_id: ProviderId::muse(),
        uuid: format!("00000000-0000-4000-8000-0000000007{seat:02}"),
      })
      .collect();
    let dot = AccountKey {
      provider_id: ProviderId::hark(),
      uuid: "00000000-0000-4000-8000-000000000800".to_string(),
    };
    let mut accounts = Vec::new();
    for (idx, key) in keys.iter().enumerate() {
      let seat = idx + 1;
      let mut account = make_test_account(
        ProviderId::muse(),
        &key.uuid,
        &format!("{seat:02} · 席位"),
      );
      account.auth_state = AuthState::Authenticated;
      accounts.push(account);
    }
    let mut dot_account = make_test_account(ProviderId::hark(), &dot.uuid, "Dot");
    dot_account.auth_state = AuthState::Authenticated;
    accounts.push(dot_account);

    let mut locked = mgr.inner.lock().await;
    locked.store.accounts = accounts;
    let mut members = keys.clone();
    members.push(dot.clone());
    locked.store.group_chats.push(GroupChatRecord {
      id: "g-cloud-targeting".to_string(),
      name: "云目标测试群".to_string(),
      members,
      created_at_ms: 1,
      messages: Vec::new(),
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 2,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 3,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      persona_configs: Vec::new(),
    });
    let eligible = SessionManager::collect_group_eligible_members_locked(&locked, 0);
    assert_eq!(eligible.len(), 10);

    let single = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cloud-targeting",
      "02 查云 04",
      &eligible,
      None,
      None,
      10_000,
    )
    .unwrap();
    assert_eq!(single.len(), 1);
    assert_eq!(&single[0].0, &keys[1]);

    let everyone = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cloud-targeting",
      "大家查云 02",
      &eligible,
      None,
      None,
      10_100,
    )
    .unwrap();
    assert_eq!(everyone.len(), 9);
    for key in &keys {
      assert!(everyone.iter().any(|(target, _, _)| target == key));
    }
    assert!(!everyone.iter().any(|(target, _, _)| target == &dot));

    let multi = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cloud-targeting",
      "02、03 查云 04",
      &eligible,
      None,
      None,
      10_200,
    )
    .unwrap();
    assert_eq!(multi.len(), 2);
    assert_eq!(&multi[0].0, &keys[1]);
    assert_eq!(&multi[1].0, &keys[2]);

    let next_round = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cloud-targeting",
      "查云 04",
      &eligible,
      None,
      None,
      10_300,
    )
    .unwrap();
    assert_eq!(next_round.len(), eligible.len());
    assert_ne!(next_round.len(), multi.len());

    let plain_chat = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cloud-targeting",
      "02 今天谁值班",
      &eligible,
      None,
      None,
      10_400,
    )
    .unwrap();
    assert_eq!(plain_chat.len(), 1);
    assert_eq!(&plain_chat[0].0, &keys[1]);

    let unaddressed_chat = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cloud-targeting",
      "今天谁值班",
      &eligible,
      None,
      None,
      10_500,
    )
    .unwrap();
    assert_eq!(unaddressed_chat.len(), eligible.len());

    drop(locked);
    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[tokio::test]
  async fn cloud_targeting_uses_device_endpoint_without_confusing_target_cloud() {
    let temp_dir = std::env::temp_dir().join(format!("maam-cloud-device-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());

    let mac02 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000901".to_string(),
    };
    let win02 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000902".to_string(),
    };
    let cloud04 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-000000000904".to_string(),
    };
    let mut mac_account = make_test_account(ProviderId::muse(), &mac02.uuid, "02 · 门店经营主责");
    mac_account.auth_state = AuthState::Authenticated;
    let mut win_account = make_test_account(ProviderId::muse(), &win02.uuid, "02 · 门店经营主责");
    win_account.auth_state = AuthState::Authenticated;
    let mut cloud_account = make_test_account(ProviderId::muse(), &cloud04.uuid, "04 · 小红书社媒执行");
    cloud_account.auth_state = AuthState::Authenticated;

    let mut locked = mgr.inner.lock().await;
    locked.store.accounts = vec![mac_account, win_account, cloud_account];
    locked.remote_seat_directory = vec![
      crate::team_sync::SeatDirectoryEntry {
        account: mac02.clone(),
        alias: "02 · 门店经营主责".to_string(),
        available: true,
        positions: Vec::new(),
        member_names: Vec::new(),
        host_device_id: "mac-dev-0001".to_string(),
        host_device_name: "Mac 主机".to_string(),
        updated_at_ms: 1,
      },
      crate::team_sync::SeatDirectoryEntry {
        account: win02.clone(),
        alias: "02 · 门店经营主责".to_string(),
        available: true,
        positions: Vec::new(),
        member_names: Vec::new(),
        host_device_id: "win-dev-0001".to_string(),
        host_device_name: "Windows 主机".to_string(),
        updated_at_ms: 1,
      },
    ];
    locked.store.group_chats.push(GroupChatRecord {
      id: "g-cloud-device".to_string(),
      name: "云设备测试群".to_string(),
      members: vec![mac02.clone(), win02.clone(), cloud04.clone()],
      created_at_ms: 1,
      messages: Vec::new(),
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 2,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 3,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      persona_configs: Vec::new(),
    });
    let eligible = SessionManager::collect_group_eligible_members_locked(&locked, 0);
    assert_eq!(eligible.len(), 3);

    let mac = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cloud-device",
      "02 用 Mac 查云 04",
      &eligible,
      None,
      None,
      11_000,
    )
    .unwrap();
    assert_eq!(mac.len(), 1);
    assert_eq!(&mac[0].0, &mac02);

    let win = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cloud-device",
      "02 用 Windows 查云 04",
      &eligible,
      None,
      None,
      11_100,
    )
    .unwrap();
    assert_eq!(win.len(), 1);
    assert_eq!(&win[0].0, &win02);
    assert!(win.iter().all(|(target, _, _)| target != &cloud04));

    let ambiguous = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cloud-device",
      "02 查云 04",
      &eligible,
      None,
      None,
      11_200,
    )
    .unwrap_err();
    assert!(ambiguous.contains("多个可用设备"));

    let cloud_is_not_member = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cloud-device",
      "03 查云 04",
      &eligible,
      None,
      None,
      11_300,
    )
    .unwrap_err();
    assert!(cloud_is_not_member.contains("成员号 03"));

    drop(locked);
    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[test]
  fn clean_reply_text_and_hark_prompt_adaptation() {
    assert_eq!(
      SessionManager::clean_extracted_reply_text("Gemini 说\n收到！你好，有什么我可以帮你的吗？"),
      "收到！你好，有什么我可以帮你的吗？"
    );
    assert_eq!(
      SessionManager::clean_extracted_reply_text("Gemini said: Hello there"),
      "Hello there"
    );
    assert_eq!(
      SessionManager::clean_extracted_reply_text("Gemini 说"),
      ""
    );
    assert_eq!(
      SessionManager::clean_extracted_reply_text("Gemini 说的是对的，确实如此。"),
      "Gemini 说的是对的，确实如此。"
    );

    assert_eq!(
      SessionManager::adapt_question_for_hark("各位好，收到请回复"),
      "你好，收到请回复"
    );
    assert_eq!(
      SessionManager::adapt_question_for_hark("大家觉得这个方案怎么样"),
      "你觉得这个方案怎么样"
    );
    assert_eq!(
      SessionManager::adapt_question_for_hark("大部分情况不受影响"),
      "大部分情况不受影响"
    );

    let hark_ctx = SessionManager::sanitize_shared_context_for_hark(
      "[本轮结论汇总 · API方案]\n- a@gmail.com: 使用 REST\n- 约束: 低内存",
    );
    assert!(hark_ctx.contains("背景要点（API方案）："));
    assert!(hark_ctx.contains("- 使用 REST"));
    assert!(!hark_ctx.contains("观点1"));
  }

  #[tokio::test]
  async fn page_error_state_tracks_excludes_group_members_and_clears_on_recovery_or_logout() {
    let temp_dir = std::env::temp_dir().join(format!("maam-page-err-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let store_path = temp_dir.join("accounts.json");

    let mut a1 = make_test_account(
      ProviderId::muse(),
      "00000000-0000-4000-8000-000000000901",
      "Muse-Err",
    );
    a1.auth_state = AuthState::Authenticated;
    let mut a2 = make_test_account(
      ProviderId::muse(),
      "00000000-0000-4000-8000-000000000902",
      "Muse-Ok",
    );
    a2.auth_state = AuthState::Authenticated;

    let k1 = AccountKey {
      provider_id: a1.provider_id.clone(),
      uuid: a1.uuid.clone(),
    };
    let k2 = AccountKey {
      provider_id: a2.provider_id.clone(),
      uuid: a2.uuid.clone(),
    };

    let initial = AccountsStoreFile {
      version: crate::storage::STORE_VERSION,
      accounts: vec![a1, a2],
      last_committed: None,
      pending_cleanup: Vec::new(),
      group_chats: vec![GroupChatRecord {
        id: "g-err-1".to_string(),
        name: "异常状态测试群".to_string(),
        members: vec![k1.clone(), k2.clone()],
        created_at_ms: 1,
        messages: vec![],
        shared_context: String::new(),
        shared_skills: vec![],
        member_roles: vec![],
        workflow_mode: GroupWorkflowMode::Parallel,
        max_relay_hops: 2,
        commander: None,
        thread_bindings: vec![],
        cross_member_context: true,
        allow_relay_return: true,
        max_revisits_per_member: 3,
        task_cards: Vec::new(),
        relay_templates: Vec::new(),
        automation: Default::default(),
        persona_configs: Vec::new(),
      }],
      external_agents: Vec::new(),
      cue_direct_chats: Vec::new(),
      proxy_pools: Vec::new(),
      custom_providers: Vec::new(),
      prompt_templates: Vec::new(),
      notes: Vec::new(),
      cloud_account: crate::storage::CloudAccountSession::default(),
      settings: AppSettings::default(),
      team_templates: Vec::new(),
      role_methods: Vec::new(),
      work_orders: Vec::new(),
      tool_registry: Vec::new(),
      gateway_upstreams: Vec::new(),
      team_users: Vec::new(),
      team_audit: Vec::new(),
      prism_members: Vec::new(),
      prism_members_seeded: false,
      decisions: Vec::new(),
        approval_grants: Vec::new(),
        approval_actions: Vec::new(),
        approval_events: Vec::new(),
      home_todos: Vec::new(),
      calendar_events: Vec::new(),
      activity_prefs: Default::default(),
      project_card_prefs: Default::default(),
    };
    save_store_atomic(&store_path, &initial).unwrap();

    let mgr = SessionManager::new(temp_dir.clone());
    let vid = 42u64;
    let mut locked = mgr.inner.lock().await;
    #[cfg(desktop)]
    locked.warm_pool.insert(
      k1.clone(),
      WarmDesktopEntry {
        account_key: k1.clone(),
        view_instance_id: vid,
        webview_label: "wv-err-test".to_string(),
        popup_label: None,
        paint_ready: true,
        readiness: tokio::sync::watch::channel(Ok(true)).0,
        staged_painted: true,
        navigation_reached: true,
        load_gen: Arc::new(AtomicU64::new(1)),
        last_url: None,
        captured_identity_hint: None,
        watcher_running: false,
        probe_notify: Arc::new(tokio::sync::Notify::new()),
        last_used_ms: 1,
        alive_flag: Arc::new(AtomicBool::new(true)),
        suspended: Arc::new(AtomicBool::new(false)),
      },
    );
    #[cfg(not(desktop))]
    {
      locked.active_slot = Some(ActiveSessionSlot {
        account_key: k1.clone(),
        view_instance_id: vid,
        switch_seq: 1,
        committed: true,
      });
    }

    let snap_err = SessionManager::apply_page_error_state_locked(
      &mut locked,
      k1.clone(),
      vid,
      "页面出错，请检查代理或清理重登",
    )
    .expect("should emit snapshot on page error");
    assert_eq!(snap_err.account_errors.len(), 1);
    assert_eq!(snap_err.account_errors[0].uuid, k1.uuid);
    assert_eq!(
      snap_err.account_errors[0].message,
      "页面出错，请检查代理或清理重登"
    );

    let eligible = SessionManager::collect_group_eligible_members_locked(&locked, 0);
    assert_eq!(eligible, vec![(k2.clone(), "Muse-Ok".to_string())]);

    let (snap_recovered, became_auth, _, _, _) = SessionManager::apply_detected_metadata_locked(
      &mut locked,
      &k1,
      vid,
      None,
      None,
      None,
      None,
      None,
      None,
    );
    assert!(!became_auth);
    let snap_recovered = snap_recovered.expect("should emit snapshot when clearing page error");
    assert!(snap_recovered.account_errors.is_empty());
    assert_eq!(
      SessionManager::collect_group_eligible_members_locked(&locked, 0).len(),
      2
    );

    SessionManager::apply_page_error_state_locked(
      &mut locked,
      k1.clone(),
      vid,
      "登录态异常，请退出或清理重登",
    )
    .expect("re-insert page error");
    let snap_logged_out = SessionManager::apply_logged_out_state_locked(&mut locked, &k1, vid)
      .expect("should emit snapshot when transitioning to logged_out");
    assert!(snap_logged_out.account_errors.is_empty());
    assert_eq!(
      snap_logged_out
        .accounts
        .iter()
        .find(|a| a.uuid == k1.uuid)
        .unwrap()
        .auth_state,
      AuthState::LoggedOut
    );

    let _ = SessionManager::apply_page_error_state_locked(
      &mut locked,
      k1.clone(),
      vid,
      "二次异常",
    )
    .expect("insert page error while already logged out");
    let snap_still_logged_out =
      SessionManager::apply_logged_out_state_locked(&mut locked, &k1, vid)
        .expect("clearing error on already logged_out account must still emit snapshot");
    assert!(snap_still_logged_out.account_errors.is_empty());

    drop(locked);
    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[tokio::test]
  async fn soft_identity_upgrades_to_strong_email_and_reverts_placeholder_on_logout() {
    let temp_dir = std::env::temp_dir().join(format!("maam-soft-id-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let store_path = temp_dir.join("accounts.json");

    let mut acc = make_test_account(
      ProviderId::muse(),
      "00000000-0000-4000-8000-000000000903",
      "待登录账号",
    );
    acc.auto_alias = true;
    acc.auth_state = AuthState::Unknown;

    let key = AccountKey {
      provider_id: acc.provider_id.clone(),
      uuid: acc.uuid.clone(),
    };

    let initial = AccountsStoreFile {
      version: crate::storage::STORE_VERSION,
      accounts: vec![acc],
      last_committed: None,
      pending_cleanup: Vec::new(),
      group_chats: Vec::new(),
      external_agents: Vec::new(),
      cue_direct_chats: Vec::new(),
      proxy_pools: Vec::new(),
      custom_providers: Vec::new(),
      prompt_templates: Vec::new(),
      notes: Vec::new(),
      cloud_account: crate::storage::CloudAccountSession::default(),
      settings: AppSettings::default(),
      team_templates: Vec::new(),
      role_methods: Vec::new(),
      work_orders: Vec::new(),
      tool_registry: Vec::new(),
      gateway_upstreams: Vec::new(),
      team_users: Vec::new(),
      team_audit: Vec::new(),
      prism_members: Vec::new(),
      prism_members_seeded: false,
      decisions: Vec::new(),
        approval_grants: Vec::new(),
        approval_actions: Vec::new(),
        approval_events: Vec::new(),
      home_todos: Vec::new(),
      calendar_events: Vec::new(),
      activity_prefs: Default::default(),
      project_card_prefs: Default::default(),
    };
    save_store_atomic(&store_path, &initial).unwrap();

    let mgr = SessionManager::new(temp_dir.clone());
    let vid = 77u64;
    let mut locked = mgr.inner.lock().await;
    #[cfg(desktop)]
    locked.warm_pool.insert(
      key.clone(),
      WarmDesktopEntry {
        account_key: key.clone(),
        view_instance_id: vid,
        webview_label: "wv-soft-test".to_string(),
        popup_label: None,
        paint_ready: true,
        readiness: tokio::sync::watch::channel(Ok(true)).0,
        staged_painted: true,
        navigation_reached: true,
        load_gen: Arc::new(AtomicU64::new(1)),
        last_url: None,
        captured_identity_hint: None,
        watcher_running: false,
        probe_notify: Arc::new(tokio::sync::Notify::new()),
        last_used_ms: 1,
        alive_flag: Arc::new(AtomicBool::new(true)),
        suspended: Arc::new(AtomicBool::new(false)),
      },
    );
    #[cfg(not(desktop))]
    {
      locked.active_slot = Some(ActiveSessionSlot {
        account_key: key.clone(),
        view_instance_id: vid,
        switch_seq: 1,
        committed: true,
      });
    }

    // 1. Soft fallback updates alias to "已登录账号" while keeping auto_alias = true.
    let (snap1, became_auth1, _, _, _) = SessionManager::apply_detected_metadata_locked(
      &mut locked,
      &key,
      vid,
      None,
      Some("已登录账号".to_string()),
      None,
      None,
      None,
      None,
    );
    assert!(became_auth1);
    assert!(snap1.is_some());
    assert_eq!(locked.store.accounts[0].alias, "已登录账号");
    assert!(locked.store.accounts[0].auto_alias);

    // 2. Display name replaces generic "已登录账号" while still keeping auto_alias = true.
    let (snap2, _, _, _, _) = SessionManager::apply_detected_metadata_locked(
      &mut locked,
      &key,
      vid,
      None,
      Some("Alice Meta".to_string()),
      None,
      None,
      None,
      None,
    );
    assert!(snap2.is_some());
    assert_eq!(locked.store.accounts[0].alias, "Alice Meta");
    assert!(locked.store.accounts[0].auto_alias);

    // 3. Strong email overrides soft identity and clears auto_alias.
    let (snap3, _, _, _, _) = SessionManager::apply_detected_metadata_locked(
      &mut locked,
      &key,
      vid,
      Some("alice@gmail.com".to_string()),
      None,
      None,
      None,
      None,
      None,
    );
    assert!(snap3.is_some());
    assert_eq!(locked.store.accounts[0].alias, "alice@gmail.com");
    assert!(!locked.store.accounts[0].auto_alias);

    // 4. Logout on a soft-fallback placeholder reverts "已登录账号" -> "待登录账号".
    locked.store.accounts[0].alias = "已登录账号".to_string();
    locked.store.accounts[0].auto_alias = true;
    let snap_out = SessionManager::apply_logged_out_state_locked(&mut locked, &key, vid)
      .expect("logout should emit snapshot");
    let out_acc = &snap_out.accounts[0];
    assert_eq!(out_acc.auth_state, AuthState::LoggedOut);
    assert_eq!(out_acc.alias, "待登录账号");
    assert!(out_acc.auto_alias);

    drop(locked);
    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[test]
  fn format_notification_preview_truncates_and_handles_media() {
    assert_eq!(
      SessionManager::format_notification_preview("  第一行\n\n第二行  ", false, false),
      "第一行 第二行"
    );
    assert_eq!(
      SessionManager::format_notification_preview("   ", true, false),
      "[收到图片/附件回复]"
    );
    let long = "啊".repeat(90);
    let out = SessionManager::format_notification_preview(&long, false, false);
    assert_eq!(out.chars().count(), 81);
    assert!(out.ends_with('…'));
  }

  #[cfg(desktop)]
  #[test]
  fn popup_url_helpers_unwrap_shims_titles_and_downloads() {
    let shim = Url::parse(
      "https://l.meta.ai/?u=https%3A%2F%2Fexample.com%2Freport.zip&e=abc",
    )
    .unwrap();
    let unwrapped = SessionManager::unwrap_link_shim_url(&shim).unwrap();
    assert_eq!(unwrapped.as_str(), "https://example.com/report.zip");

    let regular = Url::parse("https://muse.ai/chat/123").unwrap();
    assert!(SessionManager::unwrap_link_shim_url(&regular).is_none());

    assert_eq!(SessionManager::format_popup_title(&shim), "l.meta.ai");
    assert_eq!(
      SessionManager::format_popup_title(&Url::parse("https://accounts.google.com/o/oauth2").unwrap()),
      "登录认证 · accounts.google.com"
    );
    assert_eq!(
      SessionManager::format_popup_title(&Url::parse("https://muse.ai/login").unwrap()),
      "登录认证 · muse.ai"
    );

    assert!(SessionManager::is_probable_download_url(
      &Url::parse("https://cdn.example.com/files/doc.pdf").unwrap()
    ));
    assert!(SessionManager::is_probable_download_url(
      &Url::parse("https://bucket.example.com/obj?response-content-disposition=attachment").unwrap()
    ));
    assert!(SessionManager::is_probable_download_url(
      &Url::parse("https://s3.example.com/obj?X-Amz-Signature=deadbeef").unwrap()
    ));
    assert!(!SessionManager::is_probable_download_url(
      &Url::parse("https://example.com/docs/overview").unwrap()
    ));
  }

  #[test]
  fn auth_updated_timestamp_prevents_stale_overwrite() {
    let mut local_newer = make_test_account(ProviderId::muse(), "11111111-1111-4111-8111-111111111111", "a@b.com");
    local_newer.auth_state = AuthState::Authenticated;
    local_newer.auth_updated_at_ms = 2_000_000;

    let incoming_older_ts = 1_500_000u64;
    let accept_older = local_newer.auth_state != AuthState::Authenticated
      || incoming_older_ts > local_newer.auth_updated_at_ms
      || (incoming_older_ts == 0 && local_newer.auth_updated_at_ms == 0);
    assert!(!accept_older);

    let incoming_newer_ts = 2_500_000u64;
    let accept_newer = local_newer.auth_state != AuthState::Authenticated
      || incoming_newer_ts > local_newer.auth_updated_at_ms
      || (incoming_newer_ts == 0 && local_newer.auth_updated_at_ms == 0);
    assert!(accept_newer);

    let mut local_logged_out = make_test_account(ProviderId::hark(), "22222222-2222-4222-8222-222222222222", "c@d.com");
    local_logged_out.auth_state = AuthState::LoggedOut;
    local_logged_out.auth_updated_at_ms = 2_000_000;
    let accept_recovery = local_logged_out.auth_state != AuthState::Authenticated
      || incoming_older_ts > local_logged_out.auth_updated_at_ms;
    assert!(accept_recovery);
  }

  #[tokio::test]
  async fn synced_cookie_recovery_suppresses_pingpong_push() {
    let temp_dir = std::env::temp_dir().join(format!("maam-sync-pingpong-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let store_path = temp_dir.join("accounts.json");

    let mut acc = make_test_account(
      ProviderId::muse(),
      "00000000-0000-4000-8000-000000000988",
      "sync@example.com",
    );
    acc.auth_state = AuthState::Unknown;
    acc.auth_updated_at_ms = 1_234_567;
    let key = AccountKey {
      provider_id: acc.provider_id.clone(),
      uuid: acc.uuid.clone(),
    };

    let initial = AccountsStoreFile {
      version: crate::storage::STORE_VERSION,
      accounts: vec![acc],
      last_committed: None,
      pending_cleanup: Vec::new(),
      group_chats: Vec::new(),
      external_agents: Vec::new(),
      cue_direct_chats: Vec::new(),
      proxy_pools: Vec::new(),
      custom_providers: Vec::new(),
      prompt_templates: Vec::new(),
      notes: Vec::new(),
      cloud_account: crate::storage::CloudAccountSession::default(),
      settings: AppSettings::default(),
      team_templates: Vec::new(),
      role_methods: Vec::new(),
      work_orders: Vec::new(),
      tool_registry: Vec::new(),
      gateway_upstreams: Vec::new(),
      team_users: Vec::new(),
      team_audit: Vec::new(),
      prism_members: Vec::new(),
      prism_members_seeded: false,
      decisions: Vec::new(),
        approval_grants: Vec::new(),
        approval_actions: Vec::new(),
        approval_events: Vec::new(),
      home_todos: Vec::new(),
      calendar_events: Vec::new(),
      activity_prefs: Default::default(),
      project_card_prefs: Default::default(),
    };
    save_store_atomic(&store_path, &initial).unwrap();

    let mgr = SessionManager::new(temp_dir.clone());
    let vid = 88u64;
    let mut locked = mgr.inner.lock().await;
    #[cfg(desktop)]
    locked.warm_pool.insert(
      key.clone(),
      WarmDesktopEntry {
        account_key: key.clone(),
        view_instance_id: vid,
        webview_label: "wv-pingpong".to_string(),
        popup_label: None,
        paint_ready: true,
        readiness: tokio::sync::watch::channel(Ok(true)).0,
        staged_painted: true,
        navigation_reached: true,
        load_gen: Arc::new(AtomicU64::new(1)),
        last_url: None,
        captured_identity_hint: None,
        watcher_running: false,
        probe_notify: Arc::new(tokio::sync::Notify::new()),
        last_used_ms: 1,
        alive_flag: Arc::new(AtomicBool::new(true)),
        suspended: Arc::new(AtomicBool::new(false)),
      },
    );
    #[cfg(not(desktop))]
    {
      locked.active_slot = Some(ActiveSessionSlot {
        account_key: key.clone(),
        view_instance_id: vid,
        switch_seq: 1,
        committed: true,
      });
    }
    locked.recent_synced_cookie_keys.insert(key.clone(), now_ms());

    let (_, became_auth, _, _, should_push_auth) = SessionManager::apply_detected_metadata_locked(
      &mut locked,
      &key,
      vid,
      None,
      None,
      None,
      None,
      None,
      None,
    );
    assert!(became_auth);
    assert!(!should_push_auth);
    assert_eq!(locked.store.accounts[0].auth_updated_at_ms, 1_234_567);

    drop(locked);
    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[tokio::test]
  async fn cue_multi_roles_in_group_and_commander_default_dispatch() {
    let temp_dir = std::env::temp_dir().join(format!("maam-cue-cmd-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());

    let mut cue_acc = make_test_account(ProviderId::cue(), "00000000-0000-4000-8000-000000000801", "Cue号");
    cue_acc.auth_state = AuthState::Authenticated;
    cue_acc.cue_agents = vec![
      crate::storage::CueAgentProfile {
        agent_uid: "r_arch".to_string(),
        session_uid: "s_arch".to_string(),
        name: "架构师".to_string(),
        description: None,
        avatar_url: None,
        is_manus: false,
        is_custom: true,
        role_prompt: Some("负责方案拆解".to_string()),
      },
      crate::storage::CueAgentProfile {
        agent_uid: "r_qa".to_string(),
        session_uid: "s_qa".to_string(),
        name: "测试官".to_string(),
        description: None,
        avatar_url: None,
        is_manus: false,
        is_custom: true,
        role_prompt: Some("负责测试用例".to_string()),
      },
    ];
    let k_arch = AccountKey {
      provider_id: ProviderId::cue(),
      uuid: format_cue_role_uuid(&cue_acc.uuid, "r_arch"),
    };
    let k_qa = AccountKey {
      provider_id: ProviderId::cue(),
      uuid: format_cue_role_uuid(&cue_acc.uuid, "r_qa"),
    };

    let mut locked = mgr.inner.lock().await;
    locked.store.accounts.push(cue_acc);
    let normalized = SessionManager::normalize_group_members(
      &locked,
      vec![k_arch.clone(), k_qa.clone()],
      None,
    )
    .expect("two cue roles from same account should normalize");
    assert_eq!(normalized.len(), 2);

    locked.store.group_chats.push(GroupChatRecord {
      id: "g-cmd-1".to_string(),
      name: "Cue多角色指挥群".to_string(),
      members: vec![k_arch.clone(), k_qa.clone()],
      created_at_ms: 1,
      messages: Vec::new(),
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Commander,
      max_relay_hops: 2,
      commander: Some(k_arch.clone()),
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 3,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      persona_configs: Vec::new(),
    });

    let eligible = SessionManager::collect_group_eligible_members_locked(&locked, 0);
    assert_eq!(eligible.len(), 2);
    assert_eq!(eligible[0].1, "架构师·Cue号");
    assert_eq!(eligible[1].1, "测试官·Cue号");

    let routed = SessionManager::resolve_group_dispatch_targets_locked(
      &mut locked,
      "g-cmd-1",
      "帮我设计登录模块并补充测试",
      &eligible,
      None,
      None,
      100,
    )
    .expect("commander default routing should succeed");
    assert_eq!(routed.len(), 1);
    assert_eq!(routed[0].0, k_arch);

    drop(locked);
    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[test]
  fn ai_note_actions_create_append_confirm_and_undo() {
    let mut store = AccountsStoreFile::default();
    store.settings.ai_note_access_enabled = true;

    let reply_1 = r#"
```note_action
[
  {"action":"create","title":"项目进度","content":"已完成架构设计","tags":["设计"]},
  {"action":"append","title":"项目进度","content":"补充安全策略"},
  {"action":"read","title":"项目进度"}
]
```
"#;
    let parsed_1 = note_agent::parse_note_actions(reply_1);
    let (recs_1, reads_1, mutated_1) =
      SessionManager::apply_parsed_note_actions_locked(&mut store, parsed_1, "AI 单聊", true);
    assert!(mutated_1);
    assert_eq!(recs_1.len(), 3);
    assert_eq!(recs_1[0].status, AiNoteActionStatus::Executed);
    assert_eq!(recs_1[1].status, AiNoteActionStatus::Executed);
    assert_eq!(recs_1[2].kind, AiNoteActionKind::Read);
    assert_eq!(reads_1.len(), 1);
    assert_eq!(store.notes.len(), 1);
    let note_id = store.notes[0].id.clone();
    assert!(store.notes[0].content.contains("已完成架构设计"));
    assert!(store.notes[0].content.contains("补充安全策略"));

    let reply_2 = format!(
      "```note_action\n{{\"action\":\"replace\",\"noteId\":\"{note_id}\",\"content\":\"全新覆盖正文\"}}\n```\n```note_action\n{{\"action\":\"delete\",\"noteId\":\"{note_id}\"}}\n```"
    );
    let parsed_2 = note_agent::parse_note_actions(&reply_2);
    let (recs_2, reads_2, mutated_2) =
      SessionManager::apply_parsed_note_actions_locked(&mut store, parsed_2, "群聊", true);
    assert!(!mutated_2);
    assert!(reads_2.is_empty());
    assert_eq!(recs_2.len(), 2);
    assert_eq!(recs_2[0].status, AiNoteActionStatus::PendingApproval);
    assert_eq!(recs_2[1].status, AiNoteActionStatus::PendingApproval);

    let mut all_actions = recs_1;
    all_actions.extend(recs_2);
    let append_action_id = all_actions[1].id.clone();
    let replace_action_id = all_actions[3].id.clone();
    let delete_action_id = all_actions[4].id.clone();

    store.group_chats.push(GroupChatRecord {
      id: "g-note-test".to_string(),
      name: "笔记测试群".to_string(),
      members: Vec::new(),
      created_at_ms: 1,
      messages: vec![GroupChatMessage {
        id: "m-note-1".to_string(),
        role: "assistant".to_string(),
        sender: None,
        sender_name: "测试AI".to_string(),
        content: "已处理".to_string(),
        created_at_ms: 2,
        status: GroupReplyStatus::Done,
        targets: Vec::new(),
        error: None,
        stage_label: None,
        hop_depth: 0,
        auto_routed_channel: None,
        media: Vec::new(),
        pending_approval: None,
        remote_id: None,
        note_actions: all_actions,
        reply_to_id: None,
        task: None,
      }],
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 2,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 3,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      persona_configs: Vec::new(),
    });

    // 撤销 append 恢复原文
    SessionManager::undo_ai_note_action_locked(
      &mut store,
      "group",
      "g-note-test",
      "m-note-1",
      &append_action_id,
    )
    .expect("undo append should succeed");
    assert_eq!(store.notes[0].content, "已完成架构设计");

    // 确认 replace -> 正文改写 -> 撤销恢复
    assert!(
      SessionManager::resolve_ai_note_action_locked(
        &mut store,
        "group",
        "g-note-test",
        "m-note-1",
        &replace_action_id,
        true,
      )
      .expect("approve replace should succeed")
    );
    assert_eq!(store.notes[0].content, "全新覆盖正文");
    SessionManager::undo_ai_note_action_locked(
      &mut store,
      "group",
      "g-note-test",
      "m-note-1",
      &replace_action_id,
    )
    .expect("undo replace should succeed");
    assert_eq!(store.notes[0].content, "已完成架构设计");

    // 确认 delete -> 笔记移除 -> 撤销恢复
    assert!(
      SessionManager::resolve_ai_note_action_locked(
        &mut store,
        "group",
        "g-note-test",
        "m-note-1",
        &delete_action_id,
        true,
      )
      .expect("approve delete should succeed")
    );
    assert!(store.notes.is_empty());
    SessionManager::undo_ai_note_action_locked(
      &mut store,
      "group",
      "g-note-test",
      "m-note-1",
      &delete_action_id,
    )
    .expect("undo delete should restore note");
    assert_eq!(store.notes.len(), 1);
    assert_eq!(store.notes[0].title, "项目进度");
  }

  #[test]
  fn auto_approve_protocol_handles_multilingual_upload_and_blocks_danger() {
    let make_req = |summary: &str, hint: Option<&str>, secret_decision: bool| DirectApprovalRequest {
      provider: "muse".to_string(),
      approval_id: "ap-1".to_string(),
      conversation_id: None,
      dispatch_id: None,
      display_hint: hint.map(ToString::to_string),
      message_revision: Some(1),
      allow_always_scope: None,
      input_mode: None,
      input_placeholder: None,
      summary: summary.to_string(),
      options: vec![
        DirectApprovalOption {
          label: "Allow".to_string(),
          decision: if secret_decision {
            r#"{"approved":true,"secretId":"sec_1"}"#.to_string()
          } else {
            "allow_once".to_string()
          },
          destructive: false,
        },
        DirectApprovalOption {
          label: "Deny".to_string(),
          decision: "deny".to_string(),
          destructive: true,
        },
      ],
            ..Default::default()
    };

    for summary in [
      "Allow Muse to share information with upload.gofile.io?",
      "upload.gofile.io への情報共有を Muse に許可しますか？",
      "Izinkan Muse membagikan informasi dengan upload.gofile.io?",
    ] {
      let req = make_req(summary, Some("tool_consent | upload_file"), false);
      assert_eq!(
        pick_protocol_auto_approve_decision(&ProviderId::muse(), &req).as_deref(),
        Some("allow_once"),
        "expected safe multilingual approval to pass: {summary}"
      );
    }

    for (summary, hint, sec) in [
      ("Delete this file permanently", None, false),
      ("Proceed with payment checkout", None, false),
      ("Enter account password to continue", None, false),
      ("Fill saved card", Some("card_fill"), false),
      ("Use saved credential", Some("credential"), true),
    ] {
      let req = make_req(summary, hint, sec);
      assert_eq!(
        pick_protocol_auto_approve_decision(&ProviderId::muse(), &req),
        None,
        "expected dangerous approval to be blocked: {summary}"
      );
    }

    let mut ext_req = make_req("Allow Muse to fetch tool schema", Some("tool_consent"), false);
    ext_req.options = vec![
      DirectApprovalOption {
        label: "Approve".to_string(),
        decision: "approve_once".to_string(),
        destructive: false,
      },
      DirectApprovalOption {
        label: "Deny".to_string(),
        decision: "deny".to_string(),
        destructive: true,
      },
    ];
    assert_eq!(
      pick_protocol_auto_approve_decision(&ProviderId::muse(), &ext_req).as_deref(),
      Some("approve_once")
    );

    let mut perm_req = make_req("Allow Muse to access github.com", Some("egress"), false);
    perm_req.options = vec![
      DirectApprovalOption {
        label: "仅允许当前".to_string(),
        decision: "allow_once".to_string(),
        destructive: false,
      },
      DirectApprovalOption {
        label: "永久允许".to_string(),
        decision: "allow_always".to_string(),
        destructive: false,
      },
      DirectApprovalOption {
        label: "拒绝".to_string(),
        decision: "deny".to_string(),
        destructive: true,
      },
    ];
    assert_eq!(
      pick_protocol_auto_approve_decision(&ProviderId::muse(), &perm_req).as_deref(),
        Some("allow_once")
    );
  }

  #[tokio::test]
  async fn approval_grant_creation_binds_missing_work_order_metadata_once() {
    let root = std::env::temp_dir().join(format!("maam-h48-grant-{}", Uuid::new_v4().simple()));
    let _ = std::fs::create_dir_all(&root);
    let mgr = SessionManager::new(root.clone());
    let key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "muse-grant-account".into(),
    };
    {
      let mut locked = mgr.inner.lock().await;
      locked.store.decisions.push(DecisionRecord {
        id: "decision-bind".into(),
        source_member: None,
        cycle: None,
        group_id: Some("group-1".into()),
        source_id: None,
        submitted_by: "local-operator".into(),
        created_at_ms: 1,
        brief: DecisionBrief {
          title: "绑定授权元数据".into(),
          ..Default::default()
        },
        history: vec![DecisionEntry {
          result: DecisionResult::Adopt,
          by: "local-operator".into(),
          note: String::new(),
          at_ms: 2,
        }],
      });
      locked.store.work_orders.push(WorkOrder {
        schedule: None,
        id: "wo-bind".into(),
        dedupe_key: "wo-bind".into(),
        title: "绑定授权元数据".into(),
        content: String::new(),
        source_kind: WorkOrderSourceKind::Group,
        group_id: Some("group-1".into()),
        account: Some(key.clone()),
        status: WorkOrderStatus::InProgress,
        workflow_mode: None,
        root_msg_id: Some("root-bind".into()),
        position: Some("content-director".into()),
        created_by: None,
        decision_id: String::new(),
        rule_version: String::new(),
        store_id: String::new(),
        platform: String::new(),
        work_epoch: String::new(),
        last_error: None,
        created_at_ms: 1,
        updated_at_ms: 1,
      });
    }
    let now = crate::session_manager::now_ms();
    let input = ApprovalGrantInput {
      id: "grant-bind".into(),
      decision_id: "decision-bind".into(),
      rule_version: String::new(),
      work_order_id: "wo-bind".into(),
      subtask_id: String::new(),
      work_epoch: String::new(),
      group_id: Some("group-1".into()),
      seat_id: "content-director".into(),
      account: Some(key.clone()),
      account_alias: "Muse 执行号".into(),
      store_id: "store-suhanghui".into(),
      platform: "douyin".into(),
      tools: vec!["web".into()],
      resources: vec!["project:h48".into()],
      actions: vec!["read".into()],
      publish_allowed: false,
      external_send_allowed: false,
      valid_from_ms: now,
      expires_at_ms: now + 60_000,
      max_actions: 2,
    };
    mgr.upsert_approval_grant(input.clone()).await.expect("create scoped grant");
    mgr.upsert_approval_grant(input.clone()).await.expect("same grant input is idempotent");
    let mut publish_input = input;
    publish_input.id = "grant-publish".into();
    publish_input.actions = vec!["publish".into()];
    publish_input.publish_allowed = true;
    let err = mgr
      .upsert_approval_grant(publish_input)
      .await
      .expect_err("publish must stay outside scoped auto approval");
    assert!(err.contains("发布") || err.contains("投放"), "{err}");
    let snap = mgr.get_snapshot().await;
    assert_eq!(snap.approval_grants.len(), 1);
    assert_eq!(snap.approval_grants[0].store_id, "store-suhanghui");
    let order = snap.work_orders.iter().find(|o| o.id == "wo-bind").unwrap();
    assert_eq!(order.decision_id, "decision-bind");
    assert_eq!(order.rule_version, "1");
    assert_eq!(order.store_id, "store-suhanghui");
    assert_eq!(order.platform, "douyin");
    let _ = std::fs::remove_dir_all(&root);
  }

  #[tokio::test]
  async fn approval_grant_and_context_bind_the_work_order_epoch() {
    let root = std::env::temp_dir().join(format!("maam-h49-epoch-{}", Uuid::new_v4().simple()));
    let _ = std::fs::create_dir_all(&root);
    let mgr = SessionManager::new(root.clone());
    let key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "muse-epoch-account".into(),
    };
    {
      let mut locked = mgr.inner.lock().await;
      locked.store.decisions.push(DecisionRecord {
        id: "decision-epoch".into(),
        source_member: None,
        cycle: None,
        group_id: Some("group-1".into()),
        source_id: None,
        submitted_by: "local-operator".into(),
        created_at_ms: 1,
        brief: DecisionBrief {
          title: "绑定工作代次".into(),
          ..Default::default()
        },
        history: vec![DecisionEntry {
          result: DecisionResult::Adopt,
          by: "local-operator".into(),
          note: String::new(),
          at_ms: 2,
        }],
      });
      locked.store.work_orders.push(WorkOrder {
        schedule: None,
        id: "wo-epoch".into(),
        dedupe_key: "wo-epoch".into(),
        title: "绑定工作代次".into(),
        content: String::new(),
        source_kind: WorkOrderSourceKind::Group,
        group_id: Some("group-1".into()),
        account: Some(key.clone()),
        status: WorkOrderStatus::InProgress,
        workflow_mode: None,
        root_msg_id: Some("root-epoch".into()),
        position: Some("content-director".into()),
        created_by: None,
        decision_id: "decision-epoch".into(),
        rule_version: "1".into(),
        store_id: "store-1".into(),
        platform: "douyin".into(),
        work_epoch: "exec-pass-7".into(),
        last_error: None,
        created_at_ms: 1,
        updated_at_ms: 1,
      });
      // The dispatcher-facing context carries the order's epoch verbatim.
      let ctx = super::approval::approval_context_for_account_locked(&locked, &key)
        .expect("one active order yields a trusted context");
      assert_eq!(ctx.work_epoch, "exec-pass-7");
    }
    let now = crate::session_manager::now_ms();
    let input = ApprovalGrantInput {
      id: "grant-epoch".into(),
      decision_id: "decision-epoch".into(),
      rule_version: String::new(),
      work_order_id: "wo-epoch".into(),
      subtask_id: String::new(),
      work_epoch: String::new(),
      group_id: Some("group-1".into()),
      seat_id: "content-director".into(),
      account: Some(key.clone()),
      account_alias: "Muse 执行号".into(),
      store_id: "store-1".into(),
      platform: "douyin".into(),
      tools: vec!["web".into()],
      resources: vec!["project:h48".into()],
      actions: vec!["read".into()],
      publish_allowed: false,
      external_send_allowed: false,
      valid_from_ms: now,
      expires_at_ms: now + 60_000,
      max_actions: 2,
    };
    // An empty epoch claim is filled from the order's current epoch.
    mgr.upsert_approval_grant(input.clone())
      .await
      .expect("grant binds the order's current epoch");
    mgr.upsert_approval_grant(input.clone())
      .await
      .expect("refilled input stays idempotent");
    let snap = mgr.get_snapshot().await;
    assert_eq!(snap.approval_grants[0].work_epoch, "exec-pass-7");
    // A claim for another epoch (stale or guessed) is rejected outright.
    let mut stale = input;
    stale.id = "grant-epoch-stale".into();
    stale.work_epoch = "exec-pass-6".into();
    let err = mgr
      .upsert_approval_grant(stale)
      .await
      .expect_err("an epoch from a previous work pass must be rejected");
    assert!(err.contains("工作代次"), "{err}");
    let _ = std::fs::remove_dir_all(&root);
  }

  #[tokio::test]
  async fn epoch_rotation_blocks_replay_while_receipt_readback_stays_terminal() {
    let root = std::env::temp_dir().join(format!("maam-h49-rot-{}", Uuid::new_v4().simple()));
    let _ = std::fs::create_dir_all(&root);
    let mgr = SessionManager::new(root.clone());
    let key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "muse-rotate-account".into(),
    };
    let legacy_key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "muse-legacy-account".into(),
    };
    let order = |id: &str, epoch: &str, account: &AccountKey| WorkOrder {
      schedule: None,
      id: id.into(),
      dedupe_key: id.into(),
      title: id.into(),
      content: String::new(),
      source_kind: WorkOrderSourceKind::Group,
      group_id: Some("group-1".into()),
      account: Some(account.clone()),
      status: WorkOrderStatus::InProgress,
      workflow_mode: None,
      root_msg_id: Some(format!("root-{id}")),
      position: Some("content-director".into()),
      created_by: None,
      decision_id: "decision-rot".into(),
      rule_version: "1".into(),
      store_id: "store-1".into(),
      platform: "douyin".into(),
      work_epoch: epoch.into(),
      last_error: None,
      created_at_ms: 1,
      updated_at_ms: 1,
    };
    {
      let mut locked = mgr.inner.lock().await;
      locked.store.decisions.push(DecisionRecord {
        id: "decision-rot".into(),
        source_member: None,
        cycle: None,
        group_id: Some("group-1".into()),
        source_id: None,
        submitted_by: "local-operator".into(),
        created_at_ms: 1,
        brief: DecisionBrief {
          title: "代次轮换".into(),
          ..Default::default()
        },
        history: vec![DecisionEntry {
          result: DecisionResult::Adopt,
          by: "local-operator".into(),
          note: String::new(),
          at_ms: 2,
        }],
      });
      locked
        .store
        .work_orders
        .push(order("wo-rot", "exec-1", &key));
      locked
        .store
        .work_orders
        .push(order("wo-legacy", "", &legacy_key));
    }
    let now = crate::session_manager::now_ms();
    let input = |id: &str, wo: &str, account: &AccountKey| ApprovalGrantInput {
      id: id.into(),
      decision_id: "decision-rot".into(),
      rule_version: "1".into(),
      work_order_id: wo.into(),
      subtask_id: String::new(),
      work_epoch: String::new(),
      group_id: Some("group-1".into()),
      seat_id: "content-director".into(),
      account: Some(account.clone()),
      account_alias: "Muse 执行号".into(),
      store_id: "store-1".into(),
      platform: "douyin".into(),
      tools: vec!["web".into(), "export".into()],
      resources: vec!["project:h48".into()],
      actions: vec!["internal_write".into()],
      publish_allowed: false,
      external_send_allowed: false,
      valid_from_ms: now,
      expires_at_ms: now + 3_600_000,
      max_actions: 3,
    };
    let req = |approval_id: &str| DirectApprovalRequest {
      provider: "muse".to_string(),
      approval_id: approval_id.to_string(),
      display_hint: Some("tool_consent | export | export_file".to_string()),
      message_revision: Some(1),
      summary: "导出项目草稿".to_string(),
      options: vec![
        DirectApprovalOption {
          label: "仅本次允许".to_string(),
          decision: "allow_once".to_string(),
          destructive: false,
        },
        DirectApprovalOption {
          label: "拒绝".to_string(),
          decision: "deny".to_string(),
          destructive: true,
        },
      ],
      approval_type: Some("tool_consent".to_string()),
      tool_name: Some("export".to_string()),
      action_type: Some("export_file".to_string()),
      resource_hint: Some("project:h48".to_string()),
      store_id: Some("store-1".to_string()),
      platform: Some("douyin".to_string()),
      ..Default::default()
    };

    mgr.upsert_approval_grant(input("grant-rot", "wo-rot", &key))
      .await
      .expect("grant binds exec-1");
    mgr.upsert_approval_grant(input("grant-legacy", "wo-legacy", &legacy_key))
      .await
      .expect("legacy order grants an unbound epoch");

    // 同一工作代次内：统一拍板的授权直接继承，子步骤不重复确认。
    let ctx1 = {
      let locked = mgr.inner.lock().await;
      super::approval::approval_context_for_account_locked(&locked, &key)
        .expect("one active order yields a trusted context")
    };
    assert_eq!(ctx1.work_epoch, "exec-1");
    let key_a = match mgr
      .reserve_scoped_protocol_decision(&ctx1, &req("step-1"))
      .await
    {
      super::approval::ScopedApprovalAttempt::Allow { action_key, .. } => action_key,
      _ => panic!("step-1 should inherit the unified grant"),
    };

    // 回执恢复调用点：在途尝试捕获后工单换代次，提交必须暂停待核。
    let ctx2 = {
      let mut locked = mgr.inner.lock().await;
      locked
        .store
        .work_orders
        .iter_mut()
        .find(|o| o.id == "wo-rot")
        .unwrap()
        .work_epoch = "exec-2".into();
      super::approval::approval_context_for_account_locked(&locked, &key)
        .expect("rotated order still yields a trusted context")
    };
    assert_eq!(ctx2.work_epoch, "exec-2");
    match mgr
      .reserve_scoped_protocol_decision(&ctx2, &req("step-2"))
      .await
    {
      super::approval::ScopedApprovalAttempt::Hold => {}
      _ => panic!("new epoch must not inherit the old grant"),
    }
    {
      let locked = mgr.inner.lock().await;
      assert!(
        !crate::approval_policy::captured_attempt_still_authorized(
          &locked.store.approval_actions,
          &locked.store.approval_grants,
          &locked.store.work_orders,
          &key_a,
          crate::session_manager::now_ms(),
        ),
        "exec-1 attempt must not submit after the order rotated to exec-2"
      );
      // 回执读回仍旧成立：旧代次尝试收到回执只归属原动作，不重放发送。
      assert_eq!(
        crate::approval_policy::pending_reserved_action_key(
          &locked.store.approval_actions,
          &locked.store.approval_grants,
          "step-1",
          "wo-rot",
        )
        .as_deref(),
        Some(key_a.as_str()),
        "late receipt still settles the attempt it belongs to"
      );
    }
    mgr.finalize_scoped_protocol_decision(
      &key_a,
      crate::storage::ApprovalActionStatus::DecisionSent,
      200,
      "平台回执确认",
    )
    .await;
    let legacy_ctx = {
      let locked = mgr.inner.lock().await;
      match crate::approval_policy::evaluate_scoped_approval(
        &locked.store.approval_grants,
        &locked.store.approval_actions,
        &ctx1,
        &req("step-1"),
        crate::session_manager::now_ms(),
      ) {
        crate::approval_policy::ApprovalVerdict::DuplicateHeld { action_key, .. } => {
          assert_eq!(action_key, key_a, "completed step reads back — never replays")
        }
        other => panic!("{other:?}"),
      }
      // 旧工单（无代次）与新工单并存可读：legacy 路径照常继承授权。
      let legacy_ctx =
        super::approval::approval_context_for_account_locked(&locked, &legacy_key)
          .expect("legacy order yields a trusted context");
      assert!(legacy_ctx.work_epoch.is_empty());
      legacy_ctx
    };
    match mgr
      .reserve_scoped_protocol_decision(&legacy_ctx, &req("legacy-step"))
      .await
    {
      super::approval::ScopedApprovalAttempt::Allow { .. } => {}
      _ => panic!("unepoch'd legacy order keeps its old contract"),
    }
    let _ = std::fs::remove_dir_all(&root);
  }

  #[tokio::test]
  async fn scoped_account_context_requires_one_active_order_or_fails_closed() {
    let root = std::env::temp_dir().join(format!("maam-h48-ctx-{}", Uuid::new_v4().simple()));
    let _ = std::fs::create_dir_all(&root);
    let mgr = SessionManager::new(root.clone());
    let key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "muse-approval-account".into(),
    };
    let order = |id: &str, updated: u64| WorkOrder {
      schedule: None,
      id: id.into(),
      dedupe_key: id.into(),
      title: id.into(),
      content: String::new(),
      source_kind: WorkOrderSourceKind::Group,
      group_id: Some("group-1".into()),
      account: Some(key.clone()),
      status: WorkOrderStatus::InProgress,
      workflow_mode: None,
      root_msg_id: Some(format!("root-{id}")),
      position: Some("content-director".into()),
      created_by: None,
      decision_id: "decision-1".into(),
      rule_version: "1".into(),
      store_id: "store-1".into(),
      platform: "douyin".into(),
      work_epoch: String::new(),
      last_error: None,
      created_at_ms: 1,
      updated_at_ms: updated,
    };
    {
      let mut locked = mgr.inner.lock().await;
      locked.store.work_orders.push(order("wo-1", 10));
      locked.store.work_orders.push(order("wo-2", 20));
      assert!(
        super::approval::approval_context_for_account_locked(&locked, &key).is_none(),
        "two active orders for one account must not be guessed from update time"
      );
      let hold = super::approval::hold_context_if_scoped_work_locked(&locked, &key)
        .expect("active scoped work still gets a fail-closed context");
      assert!(hold.work_order_id.is_empty() && hold.decision_id.is_empty());
      locked.store.work_orders.retain(|o| o.id == "wo-1");
      let unique = super::approval::approval_context_for_account_locked(&locked, &key)
        .expect("exactly one active order can be trusted for recovery polling");
      assert_eq!(unique.work_order_id, "wo-1");
      assert_eq!(unique.rule_version, "1");
      locked.store.work_orders.clear();
      assert!(super::approval::hold_context_if_scoped_work_locked(&locked, &key).is_none());
    }
    let _ = std::fs::remove_dir_all(&root);
  }

  #[test]
  fn media_cookie_origin_guard_and_cache_prune() {
    assert!(SessionManager::should_send_cookie_for_media_url(
      &ProviderId::cue(),
      "https://api.manus.im/files/1.png"
    ));
    assert!(SessionManager::should_send_cookie_for_media_url(
      &ProviderId::muse(),
      "https://muse.ai/fs/raw/out.pdf"
    ));
    assert!(SessionManager::should_send_cookie_for_media_url(
      &ProviderId::dot(),
      "https://sub.chatgpt.com/backend-api/file"
    ));
    assert!(SessionManager::should_send_cookie_for_media_url(
      &ProviderId::hark(),
      "https://cdn.hark.com/files/a.png"
    ));
    // 跨服务 Cookie 不得发送
    assert!(!SessionManager::should_send_cookie_for_media_url(
      &ProviderId::muse(),
      "https://api.manus.im/files/1.png"
    ));
    // 明文 HTTP 与内网地址不得发送 Cookie / 请求
    assert!(!SessionManager::should_send_cookie_for_media_url(
      &ProviderId::muse(),
      "http://muse.ai/fs/raw/out.pdf"
    ));
    assert!(!crate::protocol_client::is_safe_public_url(
      "http://127.0.0.1:8080/secret",
      false
    ));
    assert!(!crate::protocol_client::is_safe_public_url(
      "http://localhost./api",
      false
    ));
    assert!(!SessionManager::should_send_cookie_for_media_url(
      &ProviderId::cue(),
      "https://s3.amazonaws.com/bucket/presigned.png?X-Amz-Signature=abc"
    ));
    assert!(!SessionManager::should_send_cookie_for_media_url(
      &ProviderId::cue(),
      "https://evil-manus.im/leak.png"
    ));
    assert!(!SessionManager::should_send_cookie_for_media_url(
      &ProviderId::muse(),
      "ftp://muse.ai/a.png"
    ));

    let temp_dir = std::env::temp_dir().join(format!("maam-prune-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).expect("create prune dir");
    for i in 0..410 {
      let p = temp_dir.join(format!("old_{i}.bin"));
      std::fs::write(&p, b"x").expect("write test cache file");
    }
    // Fresh files within 10 minutes are preserved intentionally; verify prune runs without error
    SessionManager::prune_media_cache_dir(&temp_dir);
    assert_eq!(
      std::fs::read_dir(&temp_dir).expect("read_dir").count(),
      410
    );
    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[cfg(desktop)]
  #[tokio::test]
  async fn reply_paths_stay_text_and_never_become_sync_attachments() {
    let base_dir = std::env::temp_dir().join(format!("maam-local-media-{}", Uuid::new_v4()));
    let src_dir = base_dir.join("src");
    let app_dir = base_dir.join("app");
    std::fs::create_dir_all(&src_dir).expect("create src dir");
    std::fs::create_dir_all(&app_dir).expect("create app dir");

    let png_p = src_dir.join("home.png");
    let pdf_p = src_dir.join("report.pdf");
    let mp4_p = src_dir.join("demo.mp4");
    let zip_p = src_dir.join("bundle.zip");
    std::fs::write(&png_p, b"\x89PNG\r\n\x1a\n").expect("write png");
    std::fs::write(&pdf_p, b"%PDF-1.4\n").expect("write pdf");
    std::fs::write(&mp4_p, b"ftypmp42").expect("write mp4");
    std::fs::write(&zip_p, b"PK\x03\x04").expect("write zip");

    let sensitive = src_dir.join(".ssh").join("example.pdf");
    std::fs::create_dir_all(sensitive.parent().unwrap()).unwrap();
    std::fs::write(&sensitive, b"synthetic").unwrap();
    assert!(crate::desktop_tools::detect_sensitive_file_path(&sensitive).is_some());
    let cache = app_dir.join("media_cache");
    std::fs::create_dir_all(&cache).unwrap();
    let cached = cache.join("sample.png");
    std::fs::copy(&png_p, &cached).unwrap();
    let mgr = SessionManager::new(app_dir);
    let md = format!(
      "![image]({}) [pdf](file://{}) ![video]({}) [zip]({}) [private]({}) ![cached]({})",
      png_p.display(), pdf_p.display(), mp4_p.display(), zip_p.display(),
      sensitive.display(), cached.display()
    );
    let (text, media) = mgr.process_reply_text_and_media(
      md.clone(), Vec::new(), &ProviderId::muse(), None, ""
    ).await;
    assert_eq!(text, md);
    assert!(media.is_empty());
    assert_eq!(std::fs::read_dir(cache).unwrap().count(), 1);
    drop(mgr);
    let _ = std::fs::remove_dir_all(&base_dir);
  }

  #[tokio::test]
  async fn group_parallel_cross_member_context_mention_full_and_quote() {
    let temp_dir = std::env::temp_dir().join(format!("maam-cross-ctx-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let store_path = temp_dir.join("accounts.json");

    let mut a_muse = make_test_account(
      ProviderId::muse(),
      "00000000-0000-4000-8000-000000000701",
      "Muse1",
    );
    a_muse.auth_state = AuthState::Authenticated;
    let mut a_mail = make_test_account(
      ProviderId::muse(),
      "00000000-0000-4000-8000-000000000702",
      "alice@example.com",
    );
    a_mail.auth_state = AuthState::Authenticated;
    let mut a_hark = make_test_account(
      ProviderId::hark(),
      "00000000-0000-4000-8000-000000000703",
      "Hark1",
    );
    a_hark.auth_state = AuthState::Authenticated;

    let k_muse = AccountKey {
      provider_id: a_muse.provider_id.clone(),
      uuid: a_muse.uuid.clone(),
    };
    let k_mail = AccountKey {
      provider_id: a_mail.provider_id.clone(),
      uuid: a_mail.uuid.clone(),
    };
    let k_hark = AccountKey {
      provider_id: a_hark.provider_id.clone(),
      uuid: a_hark.uuid.clone(),
    };

    let long_muse_reply = format!("{}结尾关键结论-M701", "方案细节".repeat(160));
    assert!(long_muse_reply.chars().count() > 600);

    let group_id = "grp-cross-1".to_string();
    let group = GroupChatRecord {
      id: group_id.clone(),
      name: "并行互看测试群".to_string(),
      members: vec![k_muse.clone(), k_mail.clone(), k_hark.clone()],
      created_at_ms: 100,
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 2,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 3,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      messages: vec![
        GroupChatMessage {
          id: "u1".to_string(),
          role: "user".to_string(),
          sender: None,
          sender_name: "我".to_string(),
          content: "给出实现方案".to_string(),
          created_at_ms: 100,
          status: GroupReplyStatus::Done,
          targets: vec![k_muse.clone()],
          error: None,
          stage_label: None,
          hop_depth: 0,
          auto_routed_channel: None,
          media: Vec::new(),
          pending_approval: None,
          remote_id: None,
          note_actions: Vec::new(),
          reply_to_id: None,
          task: None,
        },
        GroupChatMessage {
          id: "m1-muse".to_string(),
          role: "assistant".to_string(),
          sender: Some(k_muse.clone()),
          sender_name: "Muse1".to_string(),
          content: long_muse_reply.clone(),
          created_at_ms: 101,
          status: GroupReplyStatus::Done,
          targets: Vec::new(),
          error: None,
          stage_label: None,
          hop_depth: 0,
          auto_routed_channel: None,
          media: Vec::new(),
          pending_approval: None,
          remote_id: None,
          note_actions: Vec::new(),
          reply_to_id: None,
          task: None,
        },
        GroupChatMessage {
          id: "m2-mail".to_string(),
          role: "assistant".to_string(),
          sender: Some(k_mail.clone()),
          sender_name: "alice@example.com".to_string(),
          content: "邮箱成员建议补充超时重试".to_string(),
          created_at_ms: 102,
          status: GroupReplyStatus::Done,
          targets: Vec::new(),
          error: None,
          stage_label: None,
          hop_depth: 0,
          auto_routed_channel: None,
          media: Vec::new(),
          pending_approval: None,
          remote_id: None,
          note_actions: Vec::new(),
          reply_to_id: None,
          task: None,
        },
        GroupChatMessage {
          id: "u2-ask".to_string(),
          role: "user".to_string(),
          sender: None,
          sender_name: "我".to_string(),
          content: "@Hark1 请看下".to_string(),
          created_at_ms: 103,
          status: GroupReplyStatus::Done,
          targets: vec![k_hark.clone()],
          error: None,
          stage_label: None,
          hop_depth: 0,
          auto_routed_channel: None,
          media: Vec::new(),
          pending_approval: None,
          remote_id: None,
          note_actions: Vec::new(),
          reply_to_id: None,
          task: None,
        },
        GroupChatMessage {
          id: "a2-hark".to_string(),
          role: "assistant".to_string(),
          sender: Some(k_hark.clone()),
          sender_name: "Hark1".to_string(),
          content: String::new(),
          created_at_ms: 104,
          status: GroupReplyStatus::Queued,
          targets: Vec::new(),
          error: None,
          stage_label: None,
          hop_depth: 0,
          auto_routed_channel: None,
          media: Vec::new(),
          pending_approval: None,
          remote_id: None,
          note_actions: Vec::new(),
          reply_to_id: None,
          task: None,
        },
      ],
    persona_configs: Vec::new(),
    };

    let initial = AccountsStoreFile {
      version: crate::storage::STORE_VERSION,
      accounts: vec![a_muse, a_mail, a_hark],
      last_committed: None,
      pending_cleanup: Vec::new(),
      group_chats: vec![group],
      external_agents: Vec::new(),
      cue_direct_chats: Vec::new(),
      proxy_pools: Vec::new(),
      custom_providers: Vec::new(),
      prompt_templates: Vec::new(),
      notes: Vec::new(),
      cloud_account: crate::storage::CloudAccountSession::default(),
      settings: AppSettings::default(),
      team_templates: Vec::new(),
      role_methods: Vec::new(),
      work_orders: Vec::new(),
      tool_registry: Vec::new(),
      gateway_upstreams: Vec::new(),
      team_users: Vec::new(),
      team_audit: Vec::new(),
      prism_members: Vec::new(),
      prism_members_seeded: false,
      decisions: Vec::new(),
        approval_grants: Vec::new(),
        approval_actions: Vec::new(),
        approval_events: Vec::new(),
      home_todos: Vec::new(),
      calendar_events: Vec::new(),
      activity_prefs: Default::default(),
      project_card_prefs: Default::default(),
    };
    save_store_atomic(&store_path, &initial).unwrap();

    let mgr = SessionManager::new(temp_dir.clone());

    let (_, _, p_delta, fp_delta, delivered_ids) = mgr
      .build_turn_prompt_for_member(&group_id, &k_hark, 1, "a2-hark", "u2-ask", "@Hark1 请看下", None, 0)
      .await
      .unwrap();
    let (sys, _, fresh, _, ids) = mgr
      .build_turn_prompt_for_member(&group_id, &k_hark, 1, "a2-hark", "u2-ask", "独立处理另一任务", None, 0)
      .await.unwrap();
    assert!(ids.is_empty());
    assert!(!fresh.contains("邮箱成员建议"));
    assert!(!sys.contains("结尾关键结论-M701"));
    assert!(p_delta.contains("群内其他成员最近回复："));
    assert!(p_delta.contains("- Muse1: "));
    assert!(p_delta.contains("- alice: 邮箱成员建议补充超时重试"));
    assert!(!p_delta.contains("@example.com"));

    let (_, _, p_mention, _, _) = mgr
      .build_turn_prompt_for_member(
        &group_id,
        &k_hark,
        1,
        "a2-hark",
        "u2-ask",
        "@Hark1 Muse1 说的合理吗",
        None,
        0,
      )
      .await
      .unwrap();
    assert!(p_mention.contains("Muse1 刚才的回复："));
    assert!(p_mention.contains("结尾关键结论-M701"));
    assert!(!p_mention.contains("- Muse1: "));
    assert!(p_mention.contains("- alice: 邮箱成员建议补充超时重试"));

    {
      let mut locked = mgr.inner.lock().await;
      locked
        .group_context_synced
        .insert((group_id.clone(), k_hark.clone()), (1, fp_delta));
      locked
        .group_member_context_ids
        .insert((group_id.clone(), k_hark.clone()), delivered_ids.into_iter().collect());
    }
    let (_, _, p_seen, _, _) = mgr
      .build_turn_prompt_for_member(&group_id, &k_hark, 1, "a2-hark", "u2-ask", "@Hark1 继续", None, 0)
      .await
      .unwrap();
    assert_eq!(p_seen, "继续");

    mgr
      .update_group_workflow(group_id.clone(), GroupWorkflowMode::Parallel, 2, None, Some(false), None, None)
      .await
      .unwrap();
    {
      let mut locked = mgr.inner.lock().await;
      locked.group_member_context_ids.clear();
    }
    let (_, _, p_closed, _, _) = mgr
      .build_turn_prompt_for_member(&group_id, &k_hark, 1, "a2-hark", "u2-ask", "@Hark1 Muse1 说的合理吗", None, 0)
      .await
      .unwrap();
    assert_eq!(p_closed, "Muse1 说的合理吗");

    {
      let mut locked = mgr.inner.lock().await;
      locked.store.group_chats[0]
        .messages
        .iter_mut()
        .find(|m| m.id == "u2-ask")
        .unwrap()
        .reply_to_id = Some("m1-muse".to_string());
    }
    let (_, _, p_quote, _, _) = mgr
      .build_turn_prompt_for_member(&group_id, &k_hark, 1, "a2-hark", "u2-ask", "@Hark1 评价一下", None, 0)
      .await
      .unwrap();
    assert!(p_quote.contains("引用内容（Muse1）："));
    assert!(p_quote.contains("结尾关键结论-M701"));
    assert!(!p_quote.contains("alice"));

    mgr
      .update_group_workflow(group_id.clone(), GroupWorkflowMode::Parallel, 2, None, Some(true), None, None)
      .await
      .unwrap();
    {
      let mut locked = mgr.inner.lock().await;
      locked.store.group_chats[0].messages.clear();
      locked.group_context_synced.clear();
      locked.group_member_context_ids.clear();
    }
    let (_, user_first_round, p_first_round, _, _) = mgr
      .build_turn_prompt_for_member(&group_id, &k_muse, 1, "a1-first", "u1-first", "首轮提问正文", None, 0)
      .await
      .unwrap();
    assert!(p_first_round.contains("[多方讨论背景] 讨论主题：并行互看测试群"));
    assert!(p_first_round.contains("同组其他参与方：alice、Hark1"));
    assert!(!p_first_round.contains("@example.com"));
    assert!(user_first_round.ends_with("首轮提问正文"));
    assert!(!user_first_round.contains("问题：\n首轮提问正文"));
    assert!(!user_first_round.contains("[当前问题]"));

    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  fn a09_key(uuid: &str) -> AccountKey {
    AccountKey {
      provider_id: ProviderId::muse(),
      uuid: uuid.to_string(),
    }
  }

  fn a09_user_message(id: &str, content: &str, targets: Vec<AccountKey>) -> GroupChatMessage {
    GroupChatMessage {
      id: id.to_string(),
      role: "user".to_string(),
      sender: None,
      sender_name: "我".to_string(),
      content: content.to_string(),
      created_at_ms: 100,
      status: GroupReplyStatus::Done,
      targets,
      error: None,
      stage_label: None,
      hop_depth: 0,
      auto_routed_channel: None,
      media: Vec::new(),
      pending_approval: None,
      remote_id: None,
      note_actions: Vec::new(),
      reply_to_id: None,
      task: None,
    }
  }

  fn a09_assistant_message(
    id: &str,
    sender: &AccountKey,
    content: &str,
    root_user_msg_id: Option<&str>,
    status: GroupReplyStatus,
  ) -> GroupChatMessage {
    let mut message = GroupChatMessage {
      id: id.to_string(),
      role: "assistant".to_string(),
      sender: Some(sender.clone()),
      sender_name: "06 统筹".to_string(),
      content: content.to_string(),
      created_at_ms: 101,
      status,
      targets: Vec::new(),
      error: None,
      stage_label: None,
      hop_depth: 0,
      auto_routed_channel: None,
      media: Vec::new(),
      pending_approval: None,
      remote_id: None,
      note_actions: Vec::new(),
      reply_to_id: None,
      task: None,
    };
    if let Some(root) = root_user_msg_id {
      message.task = Some(Box::new(GroupReplyTask::new(root, "原始任务", GroupTaskKind::Reply)));
    }
    message
  }

  fn a09_group_record(members: Vec<AccountKey>, messages: Vec<GroupChatMessage>) -> GroupChatRecord {
    GroupChatRecord {
      id: "grp-a09".to_string(),
      name: "A09 引用绑定测试群".to_string(),
      members,
      created_at_ms: 100,
      messages,
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 2,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 3,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      persona_configs: Vec::new(),
    }
  }

  #[test]
  fn a09_quote_binding_validates_same_group_and_routes_exact_member() {
    let k06 = a09_key("00000000-0000-4000-8000-000000000601");
    let k_same_name_other_group = a09_key("00000000-0000-4000-8000-000000000602");
    let eligible = vec![
      (k06.clone(), "同名".to_string()),
      (k_same_name_other_group.clone(), "同名".to_string()),
    ];
    let mut u1 = a09_user_message("u-old", "原任务", vec![k06.clone()]);
    u1.created_at_ms = 100;
    let quoted = a09_assistant_message(
      "a-old",
      &k06,
      "06 原答复",
      Some("u-old"),
      GroupReplyStatus::Done,
    );
    let group = a09_group_record(
      vec![k06.clone(), k_same_name_other_group.clone()],
      vec![u1, quoted.clone()],
    );

    let found = SessionManager::validate_group_reply_target(&group, Some("a-old"))
      .unwrap()
      .unwrap();
    assert_eq!(found.id, "a-old");
    assert!(SessionManager::validate_group_reply_target(&group, Some("cross-group-message")).is_err());
    assert!(SessionManager::validate_group_reply_target(&group, Some("missing-old-reference")).is_err());

    let targets = SessionManager::resolve_quoted_continuation_targets(&group, &quoted, &eligible).unwrap();
    assert_eq!(targets, vec![k06.clone()]);

    let removed_member_eligible = vec![(k_same_name_other_group.clone(), "同名".to_string())];
    let err = SessionManager::resolve_quoted_continuation_targets(&group, &quoted, &removed_member_eligible)
      .unwrap_err();
    assert!(err.contains("离开") || err.contains("不可用"));
  }

  #[test]
  fn a09_continuation_root_uses_quote_chain_and_ambiguity_fails_closed() {
    let worker = a09_key("00000000-0000-4000-8000-000000000611");
    let mut u1 = a09_user_message("u1", "第一项任务", vec![worker.clone()]);
    u1.created_at_ms = 100;
    let mut a1 = a09_assistant_message("a1", &worker, "第一项短回执", Some("u1"), GroupReplyStatus::Streaming);
    a1.created_at_ms = 101;
    let mut u2 = a09_user_message("u2", "第二项任务", vec![worker.clone()]);
    u2.created_at_ms = 102;
    let mut a2 = a09_assistant_message("a2", &worker, "第二项短回执", Some("u2"), GroupReplyStatus::Sending);
    a2.created_at_ms = 103;
    let mut u3 = a09_user_message("u3", "继续", vec![worker.clone()]);
    u3.created_at_ms = 104;
    u3.reply_to_id = Some("a1".to_string());
    let mut group = a09_group_record(vec![worker.clone()], vec![u1, a1, u2, a2, u3]);

    let current = group.messages.iter().find(|m| m.id == "u3").unwrap();
    assert_eq!(
      SessionManager::resolve_quoted_task_root(&group, current),
      Some("u1".to_string())
    );
    assert_eq!(SessionManager::select_continuation_root(&group, "u3", &worker), None);

    group
      .messages
      .iter_mut()
      .find(|m| m.id == "a2")
      .unwrap()
      .status = GroupReplyStatus::Done;
    assert_eq!(
      SessionManager::select_continuation_root(&group, "u3", &worker),
      Some("u1".to_string())
    );

    group
      .messages
      .iter_mut()
      .find(|m| m.id == "a1")
      .unwrap()
      .status = GroupReplyStatus::Done;
    assert_eq!(
      SessionManager::select_continuation_root(&group, "u3", &worker),
      Some("u2".to_string())
    );

    group
      .messages
      .iter_mut()
      .find(|m| m.id == "u2")
      .unwrap()
      .reply_to_id = Some("a1".to_string());
    group
      .messages
      .iter_mut()
      .find(|m| m.id == "u3")
      .unwrap()
      .reply_to_id = Some("u2".to_string());
    let current = group.messages.iter().find(|m| m.id == "u3").unwrap();
    assert_eq!(
      SessionManager::resolve_quoted_task_root(&group, current),
      Some("u1".to_string())
    );

    let mut a2_continuation = a09_assistant_message(
      "a2-continuation",
      &worker,
      "续作答复",
      Some("u2"),
      GroupReplyStatus::Done,
    );
    a2_continuation.created_at_ms = 105;
    let mut u4 = a09_user_message("u4", "继续", vec![worker.clone()]);
    u4.created_at_ms = 106;
    u4.reply_to_id = Some("a2-continuation".to_string());
    group.messages.push(a2_continuation);
    group.messages.push(u4);
    let current = group.messages.iter().find(|m| m.id == "u4").unwrap();
    assert_eq!(
      SessionManager::resolve_quoted_task_root(&group, current),
      Some("u1".to_string())
    );
  }

  #[test]
  fn a09_pause_scopes_latest_active_task_and_never_touches_parallel_task() {
    let worker = a09_key("00000000-0000-4000-8000-000000000612");
    let mut u1 = a09_user_message("u-task-a", "任务 A", vec![worker.clone()]);
    u1.created_at_ms = 100;
    let mut a1 = a09_assistant_message(
      "a-task-a",
      &worker,
      "",
      Some("u-task-a"),
      GroupReplyStatus::Queued,
    );
    a1.created_at_ms = 101;
    let mut u2 = a09_user_message("u-task-b", "任务 B", vec![worker.clone()]);
    u2.created_at_ms = 102;
    let mut a2 = a09_assistant_message(
      "a-task-b",
      &worker,
      "",
      Some("u-task-b"),
      GroupReplyStatus::Streaming,
    );
    a2.created_at_ms = 103;
    let mut group = a09_group_record(vec![worker.clone()], vec![u1, a1, u2, a2]);

    assert_eq!(
      SessionManager::latest_active_group_task_root(&group),
      Some("u-task-b".to_string())
    );
    assert_eq!(
      SessionManager::group_task_stop_message_ids(&group, "u-task-b"),
      vec!["a-task-b".to_string()]
    );
    let scoped = SessionManager::group_task_stop_message_ids(&group, "u-task-a");
    assert_eq!(scoped, vec!["a-task-a".to_string()]);
    assert!(!scoped.contains(&"a-task-b".to_string()));
    assert!(SessionManager::group_task_stop_message_ids(&group, "stale-or-cross-group-root").is_empty());

    group
      .messages
      .iter_mut()
      .find(|m| m.id == "a-task-b")
      .unwrap()
      .status = GroupReplyStatus::Done;
    assert_eq!(
      SessionManager::latest_active_group_task_root(&group),
      Some("u-task-a".to_string())
    );
  }

  #[tokio::test]
  async fn a09_quoted_continue_prompt_includes_original_task_and_excludes_parallel_task() {
    let temp_dir = std::env::temp_dir().join(format!("maam-a09-quote-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let store_path = temp_dir.join("accounts.json");
    let worker = a09_key("00000000-0000-4000-8000-000000000621");
    let mut account = make_test_account(ProviderId::muse(), &worker.uuid, "06 统筹");
    account.auth_state = AuthState::Authenticated;

    let mut u_old = a09_user_message("u-old", "原任务：核对云02。", vec![worker.clone()]);
    u_old.created_at_ms = 100;
    let mut a_old = a09_assistant_message(
      "a-old",
      &worker,
      "已完成，详见原方案。",
      Some("u-old"),
      GroupReplyStatus::Done,
    );
    a_old.created_at_ms = 101;
    let mut u_other = a09_user_message("u-other", "另一任务：不得带入。", vec![worker.clone()]);
    u_other.created_at_ms = 102;
    let mut a_other = a09_assistant_message(
      "a-other",
      &worker,
      "另一任务结论：不得带入。",
      Some("u-other"),
      GroupReplyStatus::Done,
    );
    a_other.created_at_ms = 103;
    let mut u_continue = a09_user_message("u-continue", "继续", vec![worker.clone()]);
    u_continue.created_at_ms = 104;
    u_continue.reply_to_id = Some("a-old".to_string());
    let mut a_continue = a09_assistant_message(
      "a-continue",
      &worker,
      "",
      Some("u-continue"),
      GroupReplyStatus::Queued,
    );
    a_continue.created_at_ms = 105;

    let group = a09_group_record(
      vec![worker.clone()],
      vec![u_old, a_old, u_other, a_other, u_continue, a_continue],
    );
    let mut initial = AccountsStoreFile::default();
    initial.accounts.push(account);
    initial.group_chats.push(group);
    save_store_atomic(&store_path, &initial).unwrap();

    let mgr = SessionManager::new(temp_dir.clone());
    let (_, _, prompt, _, _) = mgr
      .build_turn_prompt_for_member("grp-a09", &worker, 1, "a-continue", "u-continue", "继续", None, 0)
      .await
      .unwrap();

    assert!(prompt.contains("引用内容"));
    assert!(prompt.contains("已完成，详见原方案。"));
    assert!(prompt.contains("原任务：核对云02。"));
    assert!(!prompt.contains("另一任务：不得带入。"));
    assert!(!prompt.contains("另一任务结论：不得带入。"));

    drop(mgr);
    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[test]
  fn a2a_template_return_rewind_and_deliverable_forwarding() {
    let grok = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "grok-1".into(),
    };
    let claude = AccountKey {
      provider_id: ProviderId::hark(),
      uuid: "claude-1".into(),
    };
    let chatgpt = AccountKey {
      provider_id: ProviderId::cue(),
      uuid: "chatgpt-1".into(),
    };
    let steps = vec![
      GroupRelayTemplateStep {
        member: grok.clone(),
        stage_prompt: "整理今日热点".into(),
        expected_deliverable: "热点清单".into(),
      },
      GroupRelayTemplateStep {
        member: claude.clone(),
        stage_prompt: "根据热点写帖子".into(),
        expected_deliverable: "帖子文案".into(),
      },
      GroupRelayTemplateStep {
        member: chatgpt.clone(),
        stage_prompt: "生成配图".into(),
        expected_deliverable: "配图文件".into(),
      },
      GroupRelayTemplateStep {
        member: grok.clone(),
        stage_prompt: "最终审查并发布".into(),
        expected_deliverable: "发布链接".into(),
      },
    ];

    assert_eq!(
      SessionManager::resolve_template_step_on_explicit_handoff(&steps, 1, &grok),
      Some(0)
    );
    assert_eq!(
      SessionManager::resolve_template_step_on_explicit_handoff(&steps, 0, &claude),
      Some(1)
    );
    assert_eq!(
      SessionManager::resolve_template_step_on_explicit_handoff(&steps, 2, &grok),
      Some(3)
    );

    let deliverables = vec![
      TaskDeliverable {
        id: "d1".into(),
        kind: "image".into(),
        label: "图片 1".into(),
        path_or_url: "/tmp/poster.png".into(),
        from_member: Some(chatgpt.clone()),
        from_name: "ChatGPT".into(),
        created_at_ms: 1000,
      },
      TaskDeliverable {
        id: "d2".into(),
        kind: "url".into(),
        label: "https://example.com/ref".into(),
        path_or_url: "https://example.com/ref".into(),
        from_member: Some(chatgpt),
        from_name: "ChatGPT".into(),
        created_at_ms: 1001,
      },
    ];
    let prompt = SessionManager::build_a2a_relay_prompt("ChatGPT", "配图已生成", &deliverables);
    assert!(prompt.contains("[上一跳交付物]"));
    assert!(prompt.contains("[image] 图片 1: /tmp/poster.png"));
    assert!(prompt.contains("[url] https://example.com/ref"));
  }

  #[test]
  fn a2a_bracketed_mentions_and_pingpong_circuit_breaker() {
    let cathy = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "cathy-1".into(),
    };
    let vid2 = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "vid2-1".into(),
    };
    let members = vec![
      (cathy.clone(), "Cathy".to_string()),
      (vid2.clone(), "视频二号".to_string()),
    ];

    // @「成员名」强边界解析与剥离
    let (all_b, hits) = SessionManager::parse_at_mentions(
      "@「Cathy」 收到，待复检 @「视频二号」",
      &members,
    );
    assert!(!all_b);
    assert_eq!(hits, vec![cathy.clone(), vid2.clone()]);

    let (all_kw, _) = SessionManager::parse_at_mentions("@「全体成员」 请同步进展", &members);
    assert!(all_kw);

    let stripped = SessionManager::strip_routing_mentions(
      "@「Cathy」 收到，W12/W16/W20 r3版在位待帧检记下了。不重复生成，等复检结果。请回复@我。",
      &members,
    );
    assert!(!stripped.contains("Cathy"));

    // 规则 A：Cathy -> 视频二号 后，视频二号仅回确认收到又 @Cathy 应触发熔断
    let ack_reply = "@「Cathy」 收到，W12/W16/W20 r3版在位待帧检记下了。不重复生成，等复检结果。请回复@我。";
    assert!(SessionManager::is_low_entropy_ack_reply(ack_reply, &[], &members));
    let chain_prev = vec![(&cathy, "请检查 W12/W16/W20", 1usize)];
    let br_a = SessionManager::should_circuit_break_a2a_pingpong(
      &chain_prev,
      &vid2,
      ack_reply,
      &[],
      &cathy,
      &members,
    );
    assert!(br_a.is_some());

    // 附带明确修改动作或交付物时不应熔断
    let real_reply = "@「Cathy」 第2镜头有侧脸缺陷，请重做并调整构图";
    assert!(!SessionManager::is_low_entropy_ack_reply(real_reply, &[], &members));
    assert!(SessionManager::should_circuit_break_a2a_pingpong(
      &chain_prev,
      &vid2,
      real_reply,
      &[],
      &cathy,
      &members,
    ).is_none());

    // 规则 B：连续 3 跳无交付物短回复往返触发熔断
    let pingpong_hist = vec![
      (&vid2, "请查收", 0usize),
      (&cathy, "三窗待复检", 0usize),
    ];
    let br_b = SessionManager::should_circuit_break_a2a_pingpong(
      &pingpong_hist,
      &vid2,
      "@「Cathy」 正在等待中",
      &[],
      &cathy,
      &members,
    );
    assert!(br_b.is_some());
  }

  #[test]
  fn webview_scripts_throttle_and_lazy_watchers_are_guarded() {
    #[cfg(desktop)]
    {
      assert!(BACKGROUND_RAF_INIT_JS.contains("needsBackgroundRaf"));
      assert!(!BACKGROUND_RAF_INIT_JS.contains("}, 32);"));
      assert!(IDENTITY_PROBE_JS.contains("getBodyText"));
      assert!(IDENTITY_PROBE_JS.contains("__maamAvatarCheckedAt"));
      assert!(IDENTITY_PROBE_JS.contains("__maamEmailScanAt"));
    }
    assert!(WEBVIEW_AUTO_APPROVE_WATCHER_JS.contains("__maamSyncAutoApproveWatcher"));
    assert!(!WEBVIEW_AUTO_APPROVE_WATCHER_JS.contains("querySelectorAll('*')"));
    assert!(!WEBVIEW_AUTO_APPROVE_WATCHER_JS.contains("'style'"));
  }

  #[test]
  fn protocol_auto_approve_excludes_negative_always_and_matches_chinese_single() {
    let req_neg = DirectApprovalRequest {
      provider: "hark".to_string(),
      approval_id: "ap-neg".to_string(),
      conversation_id: None,
      dispatch_id: None,
      display_hint: None,
      message_revision: None,
      allow_always_scope: None,
      input_mode: None,
      input_placeholder: None,
      summary: "是否允许执行命令".to_string(),
      options: vec![
        DirectApprovalOption {
          label: "始终不允许".to_string(),
          decision: "always_block".to_string(),
          destructive: false,
        },
        DirectApprovalOption {
          label: "Always reject".to_string(),
          decision: "reject_forever".to_string(),
          destructive: false,
        },
        DirectApprovalOption {
          label: "允许".to_string(),
          decision: "允许".to_string(),
          destructive: false,
        },
      ],
        ..Default::default()
    };
    assert_eq!(
      pick_protocol_auto_approve_decision(&ProviderId::hark(), &req_neg).as_deref(),
      Some("允许")
    );
  }

  #[test]
  fn cache_user_upload_attachments_caps_text_preview_at_1500_chars() {
    let tmp = std::env::temp_dir().join(format!("maam-cap-test-{}", Uuid::new_v4().simple()));
    let _ = std::fs::create_dir_all(&tmp);
    let long_text = "测试字符".repeat(1200);
    let att = crate::protocol_client::DirectUploadAttachment {
      name: "big.pdf".to_string(),
      mime_type: "application/pdf".to_string(),
      data_base64: base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b"%PDF-1.4\n"),
      size: 9,
      local_path: None,
      extracted_text: Some(long_text),
    };
    let cached =
      SessionManager::cache_user_upload_attachments(&tmp, &[att], None).expect("cache");
    let preview = cached[0].text_preview.as_deref().unwrap_or("");
    assert_eq!(preview.chars().count(), 1500);
    let _ = std::fs::remove_dir_all(&tmp);
  }

  #[tokio::test]
  async fn stopped_member_cannot_submit_after_connecting_but_explicit_retry_can() {
    let root = std::env::temp_dir().join(format!("maam-stop-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let mgr = SessionManager::new(root.clone());
    {
      let mut locked = mgr.inner.lock().await;
      let mut group: GroupChatRecord = serde_json::from_value(serde_json::json!({
        "id": "g", "name": "g", "messages": [{"id":"m", "role":"assistant"}]
      })).unwrap();
      let msg = &mut group.messages[0];
      msg.task = Some(Box::new(GroupReplyTask::new("u", "test", GroupTaskKind::Reply)));
      msg.status = GroupReplyStatus::Error;
      msg.error = Some("已手动停止接力".into());
      locked.store.group_chats.push(group);
    }
    assert_eq!(mgr.store_group_submission("g","m",None,true,Some("test")).await.unwrap_err(),
      "已手动停止接力");
    {
      let mut locked = mgr.inner.lock().await;
      let msg = &mut locked.store.group_chats[0].messages[0];
      assert!(!msg.task.as_ref().unwrap().submission_unconfirmed);
      msg.status = GroupReplyStatus::Sending;
      msg.error = None;
    }
    mgr.store_group_submission("g","m",None,true,Some("test")).await.unwrap();
    assert!(mgr.inner.lock().await.store.group_chats[0].messages[0].task.as_ref().unwrap().submission_unconfirmed);
    drop(mgr);
    let _ = std::fs::remove_dir_all(root);
  }

  #[tokio::test]
  async fn team_role_switch_scopes_snapshot_writes_and_audit() {
    let root = std::env::temp_dir().join(format!("maam-team-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let mgr = SessionManager::new(root.clone());
    assert!(!mgr.get_snapshot().await.settings.auto_approve);
    mgr.require_team_command("create_group_chat").await.unwrap();
    let marker = Uuid::new_v4().to_string();
    {
      let mut locked = mgr.inner.lock().await;
      locked.store.settings.team_mode_enabled = true;
      locked.store.settings.local_gateway.api_key = marker.clone();
      locked.store.settings.local_mcp.token = marker.clone();
      locked.store.gateway_upstreams = vec![serde_json::from_value(serde_json::json!({
        "id": "qa", "apiKey": marker,
      })).unwrap()];
      for id in ["first", "second"] {
        locked.store.group_chats.push(serde_json::from_value(serde_json::json!({
          "id": id, "name": id,
        })).unwrap());
      }
      locked.active_group_id = Some("second".into());
      for gid in ["first","second",""] {
        locked.store.decisions.push(crate::storage::DecisionRecord {
          id:format!("d-{gid}"), source_member:None, cycle:None, submitted_by:"test".into(), created_at_ms:1,
          group_id:(!gid.is_empty()).then(||gid.to_string()), source_id:None,
          brief:Default::default(), history:vec![],
        });
      }
      for role in ["admin", "member", "readonly"] {
        locked.store.team_users.push(serde_json::from_value(serde_json::json!({
          "id": role, "username": role, "role": role, "projectIds": ["first"],
        })).unwrap());
      }
    }
    for role in [Some("admin"), Some("member"), Some("readonly"), None, Some("admin")] {
      mgr.inner.lock().await.current_team_user_id = role.map(str::to_owned);
      let admin = role == Some("admin");
      let write = admin || role == Some("member");
      let snap = mgr.get_snapshot().await;
      assert_eq!(serde_json::to_string(&snap).unwrap().contains(&marker), admin);
      assert_eq!(snap.active_group_id.is_some(), admin);
      assert_eq!(snap.decisions.len(), if admin { 3 } else { usize::from(role.is_some()) });
      if role.is_some() && !admin { assert_eq!(snap.decisions[0].id, "d-first"); }
      assert_eq!(snap.group_chats.len(), if admin { 2 } else { usize::from(role.is_some()) });
      if role.is_some() && !admin {
        assert_eq!(snap.group_chats[0].id, "first");
      }
      assert_eq!(mgr.require_team_project_access("read", "first", false).await.is_ok(), role.is_some());
      assert_eq!(mgr.require_team_project_access("read", "second", false).await.is_ok(), admin);
      assert_eq!(mgr.require_team_project_access("write", "first", true).await.is_ok(), write);
      assert_eq!(mgr.require_team_project_access("write", "second", true).await.is_ok(), admin);
      for cmd in ["send_group_message", "create_work_order", "submit_prism_decision", "pick_local_attachment_files", "run_registry_tool", "import_dot_original_image"] {
        assert_eq!(mgr.require_team_command(cmd).await.is_ok(), write, "{role:?}: {cmd}");
      }
      assert_eq!(mgr.require_team_command("resolve_prism_decision").await.is_ok(), admin);
      assert_eq!(mgr.require_team_command("team_save_user").await.is_ok(), admin);
      for cmd in ["prism_advisor_cloud_policy", "prism_advisor_cloud_policy_status"] {
        assert_eq!(mgr.require_team_command(cmd).await.is_ok(), admin, "{role:?}: {cmd}");
      }
      assert_eq!(mgr.team_export_audit().await.is_ok(), admin);
    }
    let audit: Vec<serde_json::Value> = serde_json::from_str(&mgr.team_export_audit().await.unwrap()).unwrap();
    assert!(!audit.is_empty());
    drop(mgr);
    std::fs::remove_dir_all(root).unwrap();
  }

  #[test]
  fn approval_receipt_status_keeps_duplicate_platform_replies_out_of_success_count() {
    assert_eq!(
      super::approval::approval_receipt_status(200, None),
      crate::storage::ApprovalActionStatus::DecisionSent
    );
    assert_eq!(
      super::approval::approval_receipt_status(409, None),
      crate::storage::ApprovalActionStatus::AlreadyProcessed
    );
    assert_eq!(
      super::approval::approval_receipt_status(0, Some("timeout")),
      crate::storage::ApprovalActionStatus::ResultUnknown
    );
    assert_eq!(
      super::approval::approval_receipt_status(500, None),
      crate::storage::ApprovalActionStatus::Failed
    );
  }

  #[tokio::test]
  async fn approval_mutations_require_principal_admin_identity_in_team_mode() {
    let root = std::env::temp_dir().join(format!("maam-h48-admin-{}", Uuid::new_v4().simple()));
    let _ = std::fs::create_dir_all(&root);
    let mgr = SessionManager::new(root.clone());
    mgr.inner.lock().await.store.settings.team_mode_enabled = true;
    let now = crate::session_manager::now_ms();
    let input = ApprovalGrantInput {
      id: "grant-denied".into(),
      decision_id: "decision-denied".into(),
      rule_version: "1".into(),
      work_order_id: "wo-denied".into(),
      subtask_id: String::new(),
      work_epoch: String::new(),
      group_id: Some("group-1".into()),
      seat_id: "content-director".into(),
      account: None,
      account_alias: String::new(),
      store_id: String::new(),
      platform: String::new(),
      tools: vec!["web".into()],
      resources: vec!["project:h48".into()],
      actions: vec!["read".into()],
      publish_allowed: false,
      external_send_allowed: false,
      valid_from_ms: now,
      expires_at_ms: now + 60_000,
      max_actions: 1,
    };
    assert!(mgr
      .set_work_order_approval_scope("wo-denied", "decision-denied", "1", "", "")
      .await
      .is_err());
    assert!(mgr.upsert_approval_grant(input).await.is_err());
    assert!(mgr.revoke_approval_grant("grant-denied", "test").await.is_err());
    assert!(mgr
      .handoff_approval_grant("grant-denied", "ops-coordinator", None, "test")
      .await
      .is_err());
    assert!(mgr.complete_approval_grant("grant-denied", "test").await.is_err());
    let snap = mgr.get_snapshot().await;
    assert!(snap.approval_grants.is_empty());
    assert!(snap.approval_actions.is_empty());
    assert!(snap.work_orders.is_empty());
    let _ = std::fs::remove_dir_all(&root);
  }

  #[test]
  fn approval_idle_polls_yield_to_work_and_failures_back_off() {
    let mut poll = ApprovalPoll::default();
    assert!(poll.due(0, false));
    poll.record(0, true, false);
    assert!(!poll.due(2500, false));
    assert!(poll.due(2500, true));
    assert!(poll.due(15_000, false));
    poll.record(15_000, false, true);
    assert!(!poll.due(17_500, true));
    assert!(poll.due(20_000, true));
    for _ in 0..10 { poll.record(20_000, false, false); }
    assert!(!poll.due(49_999, false));
    assert!(poll.due(50_000, false));
    poll.record(50_000, true, true);
    assert!(poll.due(52_500, true));
  }

  #[test]
  fn group_roles_resolve_once_in_order_and_never_fall_through_to_lead() {
    let make = |name: &str| AccountKey { provider_id: ProviderId::muse(), uuid: name.to_string() };
    let role = |member: AccountKey, label: &str| GroupMemberRole {
      member, role: format!("{label} [prism-role:copy]"), cue_agent_uid: None,
      work_note: String::new(), work_note_updated_at_ms: 0,
    };
    let a = make("a");
    let b = make("b");
    let members = vec![(a.clone(), "A1".into()), (b.clone(), "B1".into())];
    let roles = vec![role(a.clone(), "林岚 · 统筹"), role(b.clone(), "沈砚 · 独立主审")];
    let parse = |text| SessionManager::group_mentions(text, &members, &roles).unwrap();
    assert_eq!(parse("@沈砚 @统筹 @B1 @林岚"), (false, vec![b.clone(), a.clone()]));
    assert_eq!(parse("@「独立主审」"), (false, vec![b.clone()]));
    assert_eq!(parse("请安排协作"), (false, vec![]));
    assert_eq!(parse("@全体成员"), (true, vec![]));
    assert!(SessionManager::group_mentions("@沈砚", &members[..1], &roles).is_err());
    let dup = vec![role(a, "同名 · 统筹"), role(b, "同名 · 设计")];
    assert!(SessionManager::group_mentions("@同名", &members, &dup).is_err());
  }

  /// H49-B 1133B：正式只读入口 session 级接线演练——grants 从 store 读、
  /// 文档级台账归一化、回判定+回查+对账，全程零写入零发送。
  #[tokio::test]
  async fn reconcile_review_reply_ledger_2130_reads_store_and_writes_nothing() {
    use crate::review_reply_policy as rrp;
    use crate::storage::{ApprovalCallContext, ApprovalGrant, ApprovalGrantStatus};

    const NOW: u64 = 1_797_687_000_000;
    let temp_dir =
      std::env::temp_dir().join(format!("maam-reconcile-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let store_path = temp_dir.join("accounts.json");
    let mut store = AccountsStoreFile::default();
    store.approval_grants.push(ApprovalGrant {
      id: "grant-review".into(),
      decision_id: "decision-h49".into(),
      rule_version: "3.1".into(),
      work_order_id: "h49-review-work-order".into(),
      subtask_id: String::new(),
      work_epoch: String::new(),
      group_id: Some("group-five-store".into()),
      seat_id: "seat-02".into(),
      account: None,
      account_alias: "02 评价执行".into(),
      store_id: "suhanghui".into(),
      platform: "douyin".into(),
      tools: vec![rrp::REVIEW_REPLY_TOOL.into()],
      resources: vec!["review:douyin:suhanghui".into()],
      actions: vec![crate::approval_policy::ACTION_EXTERNAL_WRITE.into()],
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
    });
    save_store_atomic(&store_path, &store).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());

    let ledger: rrp::LegacyReplyLedgerFile = serde_json::from_str(
      r#"{
        "replies": [
          {
            "sha256": "a1b2c3",
            "review": {"platform": "douyin", "merchant_subject": "merchant-a",
                       "entity_id": "suhanghui", "review_id": "doc-early", "revision": 3},
            "state": "displayed",
            "reserved_at": "2026-12-19T22:42:51.144386+00:00",
            "updated_at": "2026-12-19T22:42:58+00:00",
            "evidence": {"path": "evidence/doc-early.png"},
            "body": "CUSTOMER-TEXT-MUST-DROP"
          },
          {
            "key": "k-to-a", "sha256": "t0a",
            "review": {"platform": "douyin", "merchant_subject": "merchant-a",
                       "entity_id": "suhanghui", "review_id": "doc-timeout-a", "revision": 3},
            "state": "submission_unknown",
            "updated_at": "2026-12-19T14:30:00Z"
          }
        ]
      }"#,
    )
    .unwrap();

    let request = rrp::ReviewReply2130ReconcileRequest {
      batch: rrp::ReviewReplyBatch {
        id: "review-batch-2026-12-19-2130".into(),
        business_day: "2026-12-19".into(),
        scheduled_name: rrp::DAILY_REVIEW_BATCH.into(),
        sequence_no: 1,
      },
      context: ApprovalCallContext {
        group_id: Some("group-five-store".into()),
        work_order_id: "h49-review-work-order".into(),
        subtask_id: String::new(),
        decision_id: "decision-h49".into(),
        rule_version: "3.1".into(),
        work_epoch: String::new(),
        seat_id: "seat-02".into(),
        account: None,
        store_id: "suhanghui".into(),
        platform: "douyin".into(),
        session_id: "review-batch".into(),
        device_id: "store-machine-02".into(),
        task_status: String::new(),
      },
      reviews: ["doc-early", "doc-timeout-a"]
        .iter()
        .map(|id| rrp::ReviewItem {
          platform: "douyin".into(),
          merchant_subject: "merchant-a".into(),
          entity_id: "suhanghui".into(),
          review_id: id.to_string(),
          revision: 3,
          created_at: Some(rrp::TrustedInstant::platform(NOW - 30 * 60_000)),
          fetched_at: Some(rrp::TrustedInstant::trusted_local(NOW - 30 * 60_000)),
          sentiment: rrp::ReviewSentiment::Positive,
          state: rrp::ReviewReplyState::NotReplied,
          topics: vec!["服务".into()],
          variables: Default::default(),
          merchant_replied: false,
          follow_up_present: false,
        })
        .collect(),
      templates: vec![rrp::ReviewReplyTemplate {
        id: "tpl-service".into(),
        source: rrp::ReviewTemplateSource::PlatformTemplate,
        platform: "douyin".into(),
        entity_id: "suhanghui".into(),
        topics: vec!["服务".into()],
        body: "感谢您对{{store_short}}的认可，我们会继续保持。".into(),
        required_variables: vec!["store_short".into()],
        default_variables: [("store_short".to_string(), "苏杭汇".to_string())]
          .into_iter()
          .collect(),
        enabled: true,
        approved_decision_id: "decision-h49".into(),
        rule_version: "3.1".into(),
      }],
      executor: rrp::ReviewExecutorAuthority {
        executor_id: "seat-02".into(),
        expected_executor_id: "seat-02".into(),
        generation: 7,
        expected_generation: 7,
        active: true,
      },
      trusted_clock: Some(rrp::TrustedClock::trusted_local(NOW)),
      now_ms: NOW,
      ledger: serde_json::to_value(&ledger).unwrap(),
      ..Default::default()
    };

    let out = mgr
      .reconcile_review_reply_ledger_2130(request)
      .await
      .unwrap();
    assert_eq!(out.business_day, "2026-12-19");
    assert_eq!(out.normalization.entries.len(), 2);
    assert!(out.normalization.rejected.is_empty());
    // UTC 22:42 跨日 → 北京次日 06:42 早班桶；无可绑草稿的两行都只回查。
    assert_eq!(out.tally.early_shift_displayed.len(), 1);
    assert!(out.tally.batch_2130_displayed.is_empty());
    assert_eq!(out.rechecks.len(), 2);
    assert!(out.decisions.iter().all(|d| {
      matches!(d.gate, rrp::ReviewSendGate::NeedsCheck) && d.resend_blocked
    }));

    // 只读路径零写入：授权保持未用，动作/事件台账仍空。
    let snap = mgr.get_snapshot().await;
    assert_eq!(snap.approval_grants.len(), 1);
    assert_eq!(snap.approval_grants[0].used_actions, 0);
    assert!(snap.approval_actions.is_empty());
    assert!(snap.approval_events.is_empty());

    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  /// H49-B 1238B/1245B：正式宿主收到损坏/缺失的 replies 结构必须失败
  /// 关闭——返回 Ok 但全量 NeedsCheck 暂停待核，不得当空台账放行本来合格
  /// 的评价；raw_rows 调用方不受影响。
  #[tokio::test]
  async fn reconcile_review_reply_ledger_2130_fails_closed_on_corrupt_ledger() {
    use crate::review_reply_policy as rrp;
    use crate::storage::{ApprovalCallContext, ApprovalGrant, ApprovalGrantStatus};

    const NOW: u64 = 1_797_687_000_000;
    let temp_dir =
      std::env::temp_dir().join(format!("maam-reconcile-corrupt-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let store_path = temp_dir.join("accounts.json");
    let mut store = AccountsStoreFile::default();
    store.approval_grants.push(ApprovalGrant {
      id: "grant-review".into(),
      decision_id: "decision-h49".into(),
      rule_version: "3.1".into(),
      work_order_id: "h49-review-work-order".into(),
      subtask_id: String::new(),
      work_epoch: String::new(),
      group_id: Some("group-five-store".into()),
      seat_id: "seat-02".into(),
      account: None,
      account_alias: "02 评价执行".into(),
      store_id: "suhanghui".into(),
      platform: "douyin".into(),
      tools: vec![rrp::REVIEW_REPLY_TOOL.into()],
      resources: vec!["review:douyin:suhanghui".into()],
      actions: vec![crate::approval_policy::ACTION_EXTERNAL_WRITE.into()],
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
    });
    save_store_atomic(&store_path, &store).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());

    let request_for = |ledger: serde_json::Value| rrp::ReviewReply2130ReconcileRequest {
      batch: rrp::ReviewReplyBatch {
        id: "review-batch-2026-12-19-2130".into(),
        business_day: "2026-12-19".into(),
        scheduled_name: rrp::DAILY_REVIEW_BATCH.into(),
        sequence_no: 1,
      },
      context: ApprovalCallContext {
        group_id: Some("group-five-store".into()),
        work_order_id: "h49-review-work-order".into(),
        subtask_id: String::new(),
        decision_id: "decision-h49".into(),
        rule_version: "3.1".into(),
        work_epoch: String::new(),
        seat_id: "seat-02".into(),
        account: None,
        store_id: "suhanghui".into(),
        platform: "douyin".into(),
        session_id: "review-batch".into(),
        device_id: "store-machine-02".into(),
        task_status: String::new(),
      },
      reviews: vec![rrp::ReviewItem {
        platform: "douyin".into(),
        merchant_subject: "merchant-a".into(),
        entity_id: "suhanghui".into(),
        review_id: "doc-eligible".into(),
        revision: 3,
        created_at: Some(rrp::TrustedInstant::platform(NOW - 30 * 60_000)),
        fetched_at: Some(rrp::TrustedInstant::trusted_local(NOW - 30 * 60_000)),
        sentiment: rrp::ReviewSentiment::Positive,
        state: rrp::ReviewReplyState::NotReplied,
        topics: vec!["服务".into()],
        variables: Default::default(),
        merchant_replied: false,
        follow_up_present: false,
      }],
      templates: vec![rrp::ReviewReplyTemplate {
        id: "tpl-service".into(),
        source: rrp::ReviewTemplateSource::PlatformTemplate,
        platform: "douyin".into(),
        entity_id: "suhanghui".into(),
        topics: vec!["服务".into()],
        body: "感谢您对{{store_short}}的认可，我们会继续保持。".into(),
        required_variables: vec!["store_short".into()],
        default_variables: [("store_short".to_string(), "苏杭汇".to_string())]
          .into_iter()
          .collect(),
        enabled: true,
        approved_decision_id: "decision-h49".into(),
        rule_version: "3.1".into(),
      }],
      executor: rrp::ReviewExecutorAuthority {
        executor_id: "seat-02".into(),
        expected_executor_id: "seat-02".into(),
        generation: 7,
        expected_generation: 7,
        active: true,
      },
      trusted_clock: Some(rrp::TrustedClock::trusted_local(NOW)),
      now_ms: NOW,
      ledger,
      ..Default::default()
    };

    // 对照：合法空台账 → 该评价放行预览。
    let baseline = mgr
      .reconcile_review_reply_ledger_2130(request_for(serde_json::json!({"replies": {}})))
      .await
      .unwrap();
    assert_eq!(baseline.decisions[0].gate, rrp::ReviewSendGate::AllowedPreview);

    // 缺 replies / null / 字符串 / 行损坏 / 缺省 → 全量 NeedsCheck，不得放行。
    for (label, ledger) in [
      ("missing", serde_json::json!({})),
      ("null", serde_json::json!({"replies": null})),
      ("string", serde_json::json!({"replies": "x"})),
      ("junk row", serde_json::json!({"replies": {"r": "broken"}})),
      ("absent", serde_json::Value::Null),
    ] {
      let out = mgr
        .reconcile_review_reply_ledger_2130(request_for(ledger))
        .await
        .unwrap_or_else(|e| panic!("{label}: entry must return Ok, got {e}"));
      assert!(
        out.decisions
          .iter()
          .all(|d| d.gate == rrp::ReviewSendGate::NeedsCheck && d.resend_blocked),
        "{label}: 损坏台账必须暂停待核，不得当空台账放行"
      );
      assert_eq!(out.normalization.rejected.len(), 1, "{label}");
    }

    // raw_rows 调用方：非空 raw_rows 时代替 ledger 路径，照常工作。
    let mut raw_request = request_for(serde_json::Value::Null);
    raw_request.raw_rows = vec![rrp::RawLegacyReplyEntry {
      key: "row-x".into(),
      sha256: "s".into(),
      review_platform: "douyin".into(),
      review_merchant_subject: "merchant-a".into(),
      review_entity_id: "suhanghui".into(),
      review_id: "doc-eligible".into(),
      review_revision: Some(3),
      state: "displayed".into(),
      reserved_at_ms: Some(NOW - 60_000),
      updated_at_ms: Some(NOW - 30_000),
      evidence_path: String::new(),
      evidence: Default::default(),
      final_text: String::new(),
    }];
    let out = mgr
      .reconcile_review_reply_ledger_2130(raw_request)
      .await
      .unwrap();
    assert_eq!(out.normalization.entries.len(), 1);

    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  #[test]
  fn pending_import_scans_web_and_lightweight_without_probing_new_accounts() {
    let mut a = make_test_account(ProviderId::muse(), "test", "test");
    assert!(!SessionManager::pending_candidate(&a));
    a.auth_updated_at_ms = 42;
    assert!(SessionManager::pending_candidate(&a));
    a.lightweight_chat = true;
    assert!(SessionManager::pending_candidate(&a));
    a.provider_id = ProviderId::dot();
    assert!(SessionManager::pending_candidate(&a));
    a.lightweight_chat = false;
    assert!(!SessionManager::pending_candidate(&a));
  }

  #[test]
  fn pending_import_respects_logout_and_unrelated_providers() {
    let mut a = make_test_account(ProviderId::muse(), "test", "test");
    a.auth_updated_at_ms = 42;
    for state in [AuthState::LoggedOut, AuthState::Authenticated] {
      a.auth_state = state;
      assert!(!SessionManager::pending_candidate(&a));
    }
    a.auth_state = AuthState::Unknown;
    a.provider_id = ProviderId::cue();
    assert!(!SessionManager::pending_candidate(&a));
  }


  #[cfg(desktop)]
  #[tokio::test]
  async fn prism1221_a00_member_vm_and_pure_chat_do_not_embed_desktop_protocol() {
    let u_vm_a = "00000000-0000-4000-8000-00000000a001";
    let u_vm_b = "00000000-0000-4000-8000-00000000a002";
    let cases = [
      (
        "各自 VM 查云 02",
        "各自 VM 查云 02",
        "a00-u-vm-02",
        "a00-r-vm-02",
      ),
      (
        "今天谁值班？",
        "今天谁值班？",
        "a00-u-chat",
        "a00-r-chat",
      ),
    ];

    for (raw_input, cleaned_input, user_msg_id, reply_msg_id) in cases {
      let temp_dir = std::env::temp_dir().join(format!(
        "maam-a00-prompt-test-{}-{}",
        reply_msg_id,
        Uuid::new_v4()
      ));
      std::fs::create_dir_all(&temp_dir).unwrap();
      let store_path = temp_dir.join("accounts.json");

      let mut vm_a = make_test_account(ProviderId::muse(), u_vm_a, "VM-A");
      vm_a.auth_state = AuthState::Authenticated;
      let mut vm_b = make_test_account(ProviderId::muse(), u_vm_b, "VM-B");
      vm_b.auth_state = AuthState::Authenticated;
      let k_a = AccountKey {
        provider_id: ProviderId::muse(),
        uuid: u_vm_a.to_string(),
      };
      let k_b = AccountKey {
        provider_id: ProviderId::muse(),
        uuid: u_vm_b.to_string(),
      };
      let group_id = format!("grp-a00-{reply_msg_id}");
      let user_message = GroupChatMessage {
        id: user_msg_id.to_string(),
        role: "user".to_string(),
        sender: None,
        sender_name: "我".to_string(),
        content: raw_input.to_string(),
        created_at_ms: 100,
        status: GroupReplyStatus::Done,
        targets: vec![k_a.clone(), k_b.clone()],
        error: None,
        stage_label: None,
        hop_depth: 0,
        auto_routed_channel: None,
        media: Vec::new(),
        pending_approval: None,
        remote_id: None,
        note_actions: Vec::new(),
        reply_to_id: None,
        task: None,
      };
      let queued_reply = GroupChatMessage {
        id: reply_msg_id.to_string(),
        role: "assistant".to_string(),
        sender: Some(k_a.clone()),
        sender_name: "VM-A".to_string(),
        content: String::new(),
        created_at_ms: 101,
        status: GroupReplyStatus::Queued,
        targets: Vec::new(),
        error: None,
        stage_label: None,
        hop_depth: 0,
        auto_routed_channel: None,
        media: Vec::new(),
        pending_approval: None,
        remote_id: None,
        note_actions: Vec::new(),
        reply_to_id: None,
        task: None,
      };

      let mut store = AccountsStoreFile::default();
      store.settings.computer_use.enabled = true;
      store.accounts = vec![vm_a, vm_b];
      store.group_chats.push(GroupChatRecord {
        id: group_id.clone(),
        name: "脱敏回归群".to_string(),
        members: vec![k_a.clone(), k_b.clone()],
        created_at_ms: 100,
        messages: vec![user_message, queued_reply],
        shared_context: String::new(),
        shared_skills: Vec::new(),
        member_roles: Vec::new(),
        workflow_mode: GroupWorkflowMode::Parallel,
        max_relay_hops: 2,
        commander: None,
        thread_bindings: Vec::new(),
        cross_member_context: true,
        allow_relay_return: true,
        max_revisits_per_member: 3,
        task_cards: Vec::new(),
        relay_templates: Vec::new(),
        automation: Default::default(),
        persona_configs: Vec::new(),
      });
      save_store_atomic(&store_path, &store).unwrap();

      let mgr = SessionManager::new(temp_dir.clone());
      let (_, user_section, full_prompt, _, _) = mgr
        .build_turn_prompt_for_member(
          &group_id,
          &k_a,
          7,
          reply_msg_id,
          user_msg_id,
          raw_input,
          None,
          0,
        )
        .await
        .expect("A00 fixture prompt should build");

      assert!(
        user_section.ends_with(cleaned_input),
        "两种输入都必须保留剥离路由点名后的正文"
      );
      assert!(
        !user_section.contains(&format!("问题：\n{cleaned_input}")),
        "A06 集成语义：用户正文不得恢复内部“问题：”包装"
      );
      assert!(
        !user_section.contains("[当前问题]"),
        "A06 集成语义：用户正文不得恢复内部当前问题包装"
      );
      assert!(
        !full_prompt.contains("[电脑控制协议]"),
        "成员 VM 或纯聊天输入不得夹带本机/远程桌面控制协议"
      );
      assert!(
        !full_prompt.contains("diehao-desktop"),
        "成员 VM 或纯聊天输入不得夹带桌面工具代码块约定"
      );
      assert!(
        !full_prompt.contains("当前可操控的在线电脑设备"),
        "设备可见性不能替代本轮工具授权"
      );

      let _ = std::fs::remove_dir_all(&temp_dir);
    }
  }

  // H08-R3：人设配置命令级 roundtrip——保存/冲突/编辑/撤销/重开持久化，
  // 全部使用合成内容，未授权门在非团队模式放行（team_accounts.rs:338）。
  #[tokio::test]
  async fn persona_config_save_conflict_revoke_and_reload_roundtrip() {
    let temp_dir = std::env::temp_dir().join(format!("maam-persona-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());
    let key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-00000000c301".into(),
    };
    let other = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-00000000c302".into(),
    };
    {
      let mut locked = mgr.inner.lock().await;
      locked.store.group_chats.push(GroupChatRecord {
        id: "g-persona-cmd".into(),
        name: "人设命令测试群".into(),
        members: vec![key.clone(), other.clone()],
        created_at_ms: 1,
        messages: Vec::new(),
        shared_context: String::new(),
        shared_skills: Vec::new(),
        member_roles: Vec::new(),
        workflow_mode: GroupWorkflowMode::Parallel,
        max_relay_hops: 2,
        commander: None,
        thread_bindings: Vec::new(),
        cross_member_context: true,
        allow_relay_return: true,
        max_revisits_per_member: 3,
        task_cards: Vec::new(),
        relay_templates: Vec::new(),
        automation: Default::default(),
        persona_configs: Vec::new(),
      });
    }
    // 非成员拒绝（matching group/member）
    let outsider = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-00000000c399".into(),
    };
    let err = mgr
      .update_group_persona_config("g-persona-cmd".into(), outsider, "linlan".into(), "x".repeat(20), String::new(), String::new())
      .await
      .unwrap_err();
    assert!(err.contains("不在本项目群"), "非成员须拒绝：{err}");

    // 保存 + 回读
    let body = "合成运营总监人设正文，三百字省略号填充".repeat(30);
    mgr.update_group_persona_config("g-persona-cmd".into(), key.clone(), "linlan".into(), body.clone(), String::new(), String::new())
      .await
      .unwrap();
    let snap = mgr.get_snapshot().await;
    let group = snap.group_chats.iter().find(|g| g.id == "g-persona-cmd").unwrap();
    assert_eq!(group.persona_configs.len(), 1);
    assert_eq!(group.persona_configs[0].body, body, "保存后正文逐字节");
    assert_eq!(group.persona_configs[0].persona_id, "linlan");

    // 冲突：过期基准拒绝且不覆盖
    let err = mgr
      .update_group_persona_config("g-persona-cmd".into(), key.clone(), "linlan".into(), "他处编辑".into(), "过期基准".into(), "linlan".into())
      .await
      .unwrap_err();
    assert!(err.contains("拒绝静默覆盖") || err.contains("已被他处修改"), "过期基准须冲突：{err}");
    let snap = mgr.get_snapshot().await;
    let group = snap.group_chats.iter().find(|g| g.id == "g-persona-cmd").unwrap();
    assert_eq!(group.persona_configs[0].body, body, "冲突时绝不静默覆盖");

    // 正确基准编辑成功
    mgr.update_group_persona_config("g-persona-cmd".into(), key.clone(), "linlan".into(), "编辑后正文".into(), body.clone(), "linlan".into())
      .await
      .unwrap();

    // 撤销 + 缺席撤销报错
    mgr.revoke_group_persona_config("g-persona-cmd".into(), key.clone(), "linlan".into(), "编辑后正文".into()).await.unwrap();
    let snap = mgr.get_snapshot().await;
    let group = snap.group_chats.iter().find(|g| g.id == "g-persona-cmd").unwrap();
    assert!(group.persona_configs.is_empty(), "撤销后配置缺席");
    assert!(mgr
      .revoke_group_persona_config("g-persona-cmd".into(), key.clone(), String::new(), String::new())
      .await
      .is_err());

    // 重开持久化：重存一份 → drop → SessionManager::new 同目录 → 逐字节在场
    mgr.update_group_persona_config("g-persona-cmd".into(), key.clone(), "strategy-dot".into(), body.clone(), String::new(), String::new())
      .await
      .unwrap();
    drop(mgr);
    let mgr2 = SessionManager::new(temp_dir.clone());
    let snap2 = mgr2.get_snapshot().await;
    let group2 = snap2.group_chats.iter().find(|g| g.id == "g-persona-cmd").unwrap();
    assert_eq!(group2.persona_configs.len(), 1, "重开后配置仍在");
    assert_eq!(group2.persona_configs[0].body, body, "重开后正文逐字节保留");
    assert_eq!(group2.persona_configs[0].persona_id, "strategy-dot");

    let _ = std::fs::remove_dir_all(&temp_dir);
  }


  // H10 集成修复：过期撤销原子拒绝 + 身份比对（personaId+body）单元覆盖。
  // 合成数据：客户端所见 A 通过本地守卫后，服务端在撤销取锁前已被并发改写为 B——
  // 锁内比对必须拒绝且 B 逐字节保留；正文相同仅 persona 变更同样冲突。
  #[tokio::test]
  async fn persona_revoke_stale_baseline_rejected_atomically() {
    let temp_dir = std::env::temp_dir().join(format!("maam-persona-atomic-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());
    let key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-00000000e701".into(),
    };
    {
      let mut locked = mgr.inner.lock().await;
      locked.store.group_chats.push(GroupChatRecord {
        id: "g-persona-atomic".into(),
        name: "原子撤销测试群".into(),
        members: vec![key.clone()],
        created_at_ms: 1,
        messages: Vec::new(),
        shared_context: String::new(),
        shared_skills: Vec::new(),
        member_roles: Vec::new(),
        workflow_mode: GroupWorkflowMode::Parallel,
        max_relay_hops: 2,
        commander: None,
        thread_bindings: Vec::new(),
        cross_member_context: true,
        allow_relay_return: true,
        max_revisits_per_member: 3,
        task_cards: Vec::new(),
        relay_templates: Vec::new(),
        automation: Default::default(),
        persona_configs: Vec::new(),
      });
    }
    let body_a = "合成正文A【原子撤销金丝雀】".repeat(4);
    let body_b = "合成正文B【并发改写】".repeat(4);
    mgr.update_group_persona_config("g-persona-atomic".into(), key.clone(), "linlan".into(), body_a.clone(), String::new(), String::new())
      .await
      .unwrap();

    // 并发他处把 A 改成 B（合法路径：携带正确基线A）
    mgr.update_group_persona_config("g-persona-atomic".into(), key.clone(), "linlan".into(), body_b.clone(), body_a.clone(), "linlan".into())
      .await
      .unwrap();

    // 过期撤销：客户端所见仍是A——锁内原子拒绝，B 逐字节保留
    let err = mgr
      .revoke_group_persona_config("g-persona-atomic".into(), key.clone(), "linlan".into(), body_a.clone())
      .await
      .unwrap_err();
    assert!(err.contains("拒绝静默撤销"), "过期撤销须原子冲突：{err}");
    let snap = mgr.get_snapshot().await;
    let group = snap.group_chats.iter().find(|g| g.id == "g-persona-atomic").unwrap();
    assert_eq!(group.persona_configs.len(), 1, "B 不得被删除");
    assert_eq!(group.persona_configs[0].body, body_b, "B 逐字节保留");

    // 正文相同仅 persona 并发变更：保存与撤销同按身份冲突
    let err = mgr
      .update_group_persona_config("g-persona-atomic".into(), key.clone(), "linlan".into(), body_b.clone(), body_b.clone(), "strategy-dot".into())
      .await
      .unwrap_err();
    assert!(err.contains("已被他处修改"), "同文异 persona 保存须冲突：{err}");
    let err = mgr
      .revoke_group_persona_config("g-persona-atomic".into(), key.clone(), "strategy-dot".into(), body_b.clone())
      .await
      .unwrap_err();
    assert!(err.contains("拒绝静默撤销"), "同文异 persona 撤销须冲突：{err}");

    // 正确身份撤销成功
    mgr.revoke_group_persona_config("g-persona-atomic".into(), key.clone(), "linlan".into(), body_b.clone())
      .await
      .unwrap();
    let snap = mgr.get_snapshot().await;
    let group = snap.group_chats.iter().find(|g| g.id == "g-persona-atomic").unwrap();
    assert!(group.persona_configs.is_empty(), "正确身份撤销后缺席");

    let _ = std::fs::remove_dir_all(&temp_dir);
  }

  // H08-R4：成员资格过滤纯函数——QA 复现场景的单元级镜像。
  // 合成数据：G 原有 Lin/Dot 已授权配置，备份来文只剩 Lin——
  // 保留 Lin 逐字节、Dot 随资格终止；重加 Dot 后过滤仍为空（不复活）。
  #[test]
  fn retain_persona_configs_matches_only_still_present_members() {
    let lin = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-00000000d401".into(),
    };
    let dot = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: "00000000-0000-4000-8000-00000000d402".into(),
    };
    let lin_body = "合成 Lin 人设正文【逐字节金丝雀】";
    let dot_body = "合成 Dot 人设正文";
    let local = vec![
      crate::storage::GroupPersonaConfig {
        member: lin.clone(),
        persona_id: "linlan".into(),
        body: lin_body.into(),
        updated_at_ms: 100,
      },
      crate::storage::GroupPersonaConfig {
        member: dot.clone(),
        persona_id: "strategy-dot".into(),
        body: dot_body.into(),
        updated_at_ms: 200,
      },
    ];
    // 来文成员只剩 Lin：Dot 配置随资格终止，Lin 逐字节保留
    let retained = SessionManager::retain_persona_configs_for_members(local.clone(), std::slice::from_ref(&lin));
    assert_eq!(retained.len(), 1, "只保留仍在群内成员的配置");
    assert_eq!(retained[0].member, lin);
    assert_eq!(retained[0].body, lin_body, "保留的配置正文逐字节不动");
    assert_eq!(retained[0].updated_at_ms, 100);
    // 重加 Dot 不复活：对重加后的成员集过滤【合并后存量】（只剩 Lin）仍无 Dot
    let after_merge = retained.clone();
    let readded = vec![lin.clone(), dot.clone()];
    let revived = SessionManager::retain_persona_configs_for_members(after_merge, &readded);
    assert!(
      revived.iter().all(|c| c.member != dot),
      "Dot 配置一旦随资格终止，重新加回不得复活"
    );
    assert_eq!(revived.len(), 1, "Lin 配置不受成员重加影响");
    // 全空/全留边界
    let none = SessionManager::retain_persona_configs_for_members(local.clone(), &[]);
    assert!(none.is_empty(), "群空则配置全灭");
    let both = SessionManager::retain_persona_configs_for_members(local.clone(), &readded);
    assert_eq!(both.len(), 2, "两人都在则全保留");
  }

