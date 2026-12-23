export type ProviderId = string;
export type AuthState = "unknown" | "authenticated" | "logged_out";
export type ThemeMode = "system" | "light" | "dark";

export interface AccountKey {
  providerId: ProviderId;
  uuid: string;
}

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  shortName: string;
  enabled: boolean;
  statusText: string;
  entryUrl: string;
  homepageUrl: string;
  callbackOrigins: string[];
  verifiedMethods: string[];
  isCustom?: boolean;
}

export type CloudSyncProvider =
  | "webdav"
  | "http"
  | "cloudflare"
  | "github_gist"
  | "self_hosted";

export interface SelfHostedSyncStatus {
  connected: boolean;
  connecting: boolean;
  latestSeq: number;
  lastError: string | null;
}

export interface SelfHostedDeviceInfo {
  deviceId: string;
  deviceName: string;
  platform: string;
  createdAtMs: number;
  lastSeenMs: number;
  current: boolean;
}

export interface BrowserBridgeConfig {
  enabled: boolean;
  port: number;
  token: string;
  maxAgentSteps: number;
  requireApprovalForSensitive: boolean;
}

export interface BrowserBridgeStatus {
  supported: boolean;
  enabled: boolean;
  running: boolean;
  port: number;
  connectedClients: number;
  lastError: string | null;
  extensionDir: string | null;
}

export interface BrowserBridgeUpdateResponse {
  snapshot: ManagerSnapshot;
  status: BrowserBridgeStatus;
}

export type ImChannelKind = "wechat_ilink" | "qq_bot";
export type ImChannelTargetKind = "group" | "direct";
export type ImChannelReplyMode = "summary" | "all";

export interface ImChannelConfig {
  id: string;
  name: string;
  kind: ImChannelKind;
  enabled: boolean;
  targetKind: ImChannelTargetKind;
  targetGroupId?: string | null;
  targetAccount?: AccountKey | null;
  replyMode: ImChannelReplyMode;
  allowAllSenders: boolean;
  allowedSenders: string[];
  wechatBaseUrl: string;
  wechatBotToken: string;
  wechatBotId: string;
  wechatUserId: string;
  wechatUpdatesBuf: string;
  qqAppId: string;
  qqClientSecret: string;
  qqSandbox: boolean;
}

export interface ImChannelRuntimeStatus {
  id: string;
  running: boolean;
  connected: boolean;
  stateLabel: string;
  lastError: string | null;
  lastInboundAtMs: number | null;
  lastSenderId: string | null;
  handledCount: number;
}

export interface ImChannelSaveResponse {
  snapshot: ManagerSnapshot;
  statuses: ImChannelRuntimeStatus[];
}

export interface ImWechatQrStartResult {
  qrcode: string;
  qrSvgDataUrl: string;
  qrcodeUrl: string;
  baseUrl: string;
}

export interface ImWechatQrPollResult {
  status: string;
  botToken: string | null;
  botId: string | null;
  userId: string | null;
  baseUrl: string | null;
  message: string | null;
}

export interface WebDavConfig {
  provider?: CloudSyncProvider;
  url: string;
  username: string;
  password: string;
  filename: string;
  authHeaderName?: string;
  authToken?: string;
  gistId?: string;
  slotId?: string;
  autoSyncEnabled?: boolean;
  autoPullOnStartup?: boolean;
  autoPushOnAuth?: boolean;
  autoPullOnResume?: boolean;
  autoPushIntervalMins?: number;
  autoIncludeProxy?: boolean;
  syncDeviceId?: string;
  syncEventsCursor?: number;
  syncRealtimeEnabled?: boolean;
  syncPassphrase?: string;
  lastSyncAtMs?: number;
  lastRemoteExportedAtMs?: number;
  lastSyncStatus?: string;
  /** H46 团队非敏感同步：只交换目录/分岗/工单/拍板/聊天/知识，登录态不出本机。 */
  syncNonSensitiveOnly?: boolean;
}

/** H46 远端执行端席位视图（不含任何登录资料）。 */
export interface TeamSeatView {
  account: AccountKey;
  alias: string;
  available: boolean;
  positions: string[];
  memberNames: string[];
  hostDeviceId: string;
  hostDeviceName: string;
  updatedAtMs: number;
  hostOnline: boolean;
  lastSeenAgoMs: number;
  notice?: string | null;
}

export interface DirectChatTopic {
  id: string;
  title: string;
  threadUrl?: string | null;
  lastRemoteEventId?: string | null;
  updatedAtMs: number;
  messages: GroupChatMessage[];
}

export interface PromptTemplate {
  id: string;
  shortcut: string;
  title: string;
  content: string;
}

export interface CustomProviderRecord {
  id: string;
  name: string;
  shortName: string;
  entryUrl: string;
  allowedHosts: string[];
  createdAtMs: number;
}

export interface NotificationClickTarget {
  kind: "direct" | "group" | "test" | string;
  providerId: string | null;
  accountUuid: string | null;
  groupId: string | null;
}

export interface RelayProxyConfig {
  enabled: boolean;
  poolId?: string | null;
  nodeId?: string | null;
  manualUrl?: string | null;
  bypassTun?: boolean;
  enableIpv6?: boolean;
}

export type ComputerUseApprovalMode = "always_ask" | "auto_gui_ask_shell" | "auto_all";

export interface ComputerUseSettings {
  enabled: boolean;
  approvalMode: ComputerUseApprovalMode;
  maxSteps: number;
  appBlocklist: string[];
  appAllowlist: string[];
  allowRemoteControl?: boolean;
  localBrainAgentId?: string | null;
  localBrainAgentKeys?: string[];
}

export interface RemoteHostPresence {
  deviceId: string;
  deviceName: string;
  platform: string;
  remoteControlEnabled: boolean;
  hostedAgentIds: string[];
  lastSeenMs: number;
}

export interface DesktopPermissionStatus {
  screenRecording: boolean;
  accessibility: boolean;
  platform: string;
}

export interface DesktopControlProgressPayload {
  active: boolean;
  step: number;
  maxSteps: number;
  action: string;
  targetName: string;
}

export type McpTransportKind = "stdio" | "http";

export interface McpServerConfig {
  id: string;
  name: string;
  enabled: boolean;
  transport: McpTransportKind;
  command: string;
  args: string[];
  url: string;
  bearerToken?: string;
}

export interface LocalMcpServerConfig {
  enabled: boolean;
  port: number;
  token: string;
}

export interface LocalMcpStatus {
  supported: boolean;
  enabled: boolean;
  running: boolean;
  port: number;
  token: string;
  endpoint: string;
  lastError?: string | null;
}

export interface McpDiscoveredToolInfo {
  name: string;
  description: string;
}

export interface McpToolTestResult {
  ok: boolean;
  tools: McpDiscoveredToolInfo[];
  error?: string | null;
}

export type GatewayRoutingStrategy = "round_robin" | "failover";

export interface LocalGatewayPool {
  id: string;
  name: string;
  modelAlias: string;
  enabled: boolean;
  strategy: GatewayRoutingStrategy;
  accountKeys: string[];
}

export interface LocalGatewayConfig {
  enabled: boolean;
  port: number;
  allowLan: boolean;
  apiKey: string;
  pools: LocalGatewayPool[];
}

export interface LocalGatewayStatus {
  supported: boolean;
  enabled: boolean;
  running: boolean;
  port: number;
  allowLan: boolean;
  apiKey: string;
  baseUrl: string;
  lanUrls: string[];
  activePools: number;
  totalRequests: number;
  lastError?: string | null;
}

export interface LocalGatewayPoolTestResult {
  ok: boolean;
  accountLabel?: string | null;
  replyPreview?: string | null;
  latencyMs: number;
  error?: string | null;
}

export interface AppSettings {
  minimizeToTray: boolean;
  globalShortcut: string;
  autoApprove: boolean;
  isolateSameProxyKeepAlive: boolean;
  maxWarmDesktopViews?: number;
  idleReclaimMins?: number;
  silentSyncIntervalMins: number;
  enableProtocolTransport?: boolean;
  uiZoomPercent?: number;
  downloadDirectory?: string;
  replyNotificationEnabled?: boolean;
  replySoundEnabled?: boolean;
  replySoundPreset?: string;
  replySoundVolume?: number;
  replySoundCustomName?: string | null;
  replySoundCustomDataUrl?: string | null;
  notifyOnlyWhenBackground?: boolean;
  aiNoteAccessEnabled?: boolean;
  relayProxy?: RelayProxyConfig;
  webdav?: WebDavConfig;
  browserBridge?: BrowserBridgeConfig;
  computerUse?: ComputerUseSettings;
  imChannels?: ImChannelConfig[];
  mcpServers?: McpServerConfig[];
  localMcp?: LocalMcpServerConfig;
  localGateway?: LocalGatewayConfig;
  providerOrder?: string[];
  translationEngine?: string;
  translationTargetLang?: string;
  translationSecondaryLang?: string;
  translationMuseUuids?: string[];
  roleMethodInjectionEnabled?: boolean;
  // 团队账号模式（默认关=单人免登录；后端并行施工，缺失按单人模式）
  teamModeEnabled?: boolean;
  teamServerUrl?: string;
  // 蜂巢实验室（隔离测试入口，默认关=生产界面零变化；开启后运营中心出现「蜂巢实验室」页）
  hiveLabEnabled?: boolean;
}

export type AppearanceDensity = "comfortable" | "compact";

export interface AppearanceConfig {
  accent: string;
  density: AppearanceDensity;
  readingSize: "standard" | "large" | "larger";
  glassBlurPx: number;
  reduceMotion: boolean;
  performanceMode: boolean;
}

export interface AiReplyNotificationPayload {
  kind: "direct" | "group" | "alert" | "test";
  title: string;
  body: string;
  providerId: string | null;
  accountUuid: string | null;
  groupId: string | null;
  playSound: boolean;
  showPopup: boolean;
  onlyWhenBackground: boolean;
  windowFocused?: boolean;
}

export interface ProxyTestResult {
  ok: boolean;
  latencyMs: number;
  statusCode: number | null;
  targetHost: string;
  usedProxy: boolean;
  message: string;
  exitIp?: string;
  exitLocation?: string;
  routeLabel?: string;
}

export interface QuotaDetail {
  planLabel: string;
  planValue: string;
  planSubtext: string | null;
  planUsedPercent: number | null;
  extraLabel: string | null;
  extraValue: string | null;
  extraSubtext: string | null;
  extraUsedPercent: number | null;
}

export interface SubscriptionNode {
  id: string;
  name: string;
  protocol: string;
  server: string;
  port: number;
  outbound: unknown;
  enabled: boolean;
}

export interface ProxyPool {
  id: string;
  name: string;
  proxies: string[];
  timezone: string | null;
  subscriptionUrl?: string | null;
  nodeFilter?: string | null;
  subscriptionNodes?: SubscriptionNode[];
  subscriptionUpdatedAtMs?: number | null;
  bypassTun?: boolean;
  dynamicRotating?: boolean;
}

export interface CueAgentProfile {
  agentUid: string;
  sessionUid: string;
  name: string;
  description?: string | null;
  avatarUrl?: string | null;
  isManus: boolean;
  isCustom?: boolean;
  rolePrompt?: string | null;
}

export interface AccountRecord {
  providerId: ProviderId;
  uuid: string;
  alias: string;
  createdAtMs: number;
  autoAlias: boolean;
  proxyUrl: string | null;
  proxyViaRelay?: boolean;
  proxyPoolId?: string | null;
  proxyPoolNodeId?: string | null;
  proxySessionNonce?: string | null;
  timezone: string | null;
  avatarUrl: string | null;
  quotaText: string | null;
  quotaPercent: number | null;
  quotaDetail: QuotaDetail | null;
  authState: AuthState;
  cookieExpiresAtMs: number | null;
  cookieSessionOnly: boolean;
  lightweightChat?: boolean;
  cueAgents?: CueAgentProfile[];
  activeCueAgentUid?: string | null;
}

export interface ConflictItem {
  uuid: string;
  providers: ProviderId[];
}

export type GroupReplyStatus =
  | "queued"
  | "sending"
  | "streaming"
  | "waiting_approval"
  | "done"
  | "needs_auth"
  | "error";

export interface GroupSharedSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
}

export interface GroupMemberRole {
  member: AccountKey;
  role: string;
  cueAgentUid?: string | null;
  workNote?: string;
  workNoteUpdatedAtMs?: number;
}

export type GroupTaskCardStatus = "todo" | "in_progress" | "blocked" | "done" | "paused" | "failed";

export interface TaskDeliverable {
  id: string;
  kind: "file" | "image" | "url" | "text" | string;
  label: string;
  pathOrUrl: string;
  fromMember?: AccountKey | null;
  fromName: string;
  createdAtMs: number;
}

export interface GroupTaskCard {
  id: string;
  title: string;
  status: GroupTaskCardStatus;
  rootUserMsgId?: string | null;
  currentOwner?: AccountKey | null;
  currentOwnerName: string;
  stepLabel: string;
  hopCount: number;
  templateId?: string | null;
  templateStepIndex?: number | null;
  deliverables?: TaskDeliverable[];
  lastError?: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  lastNudgedAtMs?: number | null;
  escalatedAtMs?: number | null;
}

export interface GroupRelayTemplateStep {
  member: AccountKey;
  stagePrompt: string;
  expectedDeliverable: string;
}

export interface GroupRelayTemplate {
  id: string;
  name: string;
  description: string;
  steps: GroupRelayTemplateStep[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface GroupAutomationConfig {
  stallRemindEnabled: boolean;
  stallRemindMins: number;
  stallEscalateMins: number;
  dndEnabled: boolean;
  dndStart: string;
  dndEnd: string;
  dailyReportEnabled: boolean;
  dailyReportTime: string;
  dailyReportUseBrain: boolean;
  dailyReportPushIm: boolean;
  lastDailyReportDate?: string | null;
}

export type GroupWorkflowMode = "parallel" | "review" | "a2a_relay" | "commander";

export interface GroupThreadBinding {
  member: AccountKey;
  threadUrl: string;
  updatedAtMs: number;
}

export type ExternalAgentKind = "openai_api" | "local_cli";

export interface ExternalAgentRecord {
  id: string;
  kind: ExternalAgentKind;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  command: string;
  args: string[];
  workdir: string | null;
  createdAtMs: number;
  providerPreset?: string;
  supportsVision?: boolean;
  enableComputerUse?: boolean;
  hostDeviceId?: string | null;
  hostDeviceName?: string | null;
}

export interface SiteAdapterConfig {
  id: string;
  name: string;
  hostPatterns: string[];
  composerSelectors: string[];
  sendButtonSelectors: string[];
  stopButtonSelectors: string[];
  messageListSelectors: string[];
  assistantMessageSelectors: string[];
  newChatSelectors: string[];
  newChatUrl: string | null;
  threadUrlPatterns: string[];
  transientStatusWords: string[];
  chatApiPatterns: string[];
  preferEnterSubmit: boolean;
  asyncAgent?: boolean;
}

export interface SiteAdaptersSnapshot {
  adapters: SiteAdapterConfig[];
  overridePath: string;
  hasOverrides: boolean;
  overrideJson: string;
}

export interface GroupMediaAttachment {
  kind: "image" | "video" | "audio" | "document" | "file" | string;
  url: string;
  mimeType?: string | null;
  name?: string | null;
  localPath?: string | null;
  textPreview?: string | null;
  sizeBytes?: number | null;
  syncBlobSha256?: string | null;
  provenance?: string | null;
  contentSha256?: string | null;
}

export interface CachedMediaPayload {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  dataBase64: string;
  textContent?: string | null;
}

export interface DirectApprovalOption {
  label: string;
  decision: string;
  destructive: boolean;
}

export interface DirectApprovalRequest {
  provider: string;
  approvalId: string;
  conversationId?: string | null;
  dispatchId?: string | null;
  displayHint?: string | null;
  messageRevision?: number | null;
  inputMode?: "password" | "text" | string | null;
  inputPlaceholder?: string | null;
  summary: string;
  options: DirectApprovalOption[];
}

export interface DirectUploadAttachment {
  name: string;
  mimeType: string;
  dataBase64: string;
  size: number;
  localPath?: string;
  extractedText?: string;
}

export interface PickedLocalAttachment {
  name: string;
  mimeType: string;
  size: number;
  isBinary: boolean;
  textContent?: string;
  dataBase64?: string;
  previewDataUrl?: string;
  localPath?: string;
  /** R3-09: picker skipped this file; reason shown to the user. */
  skippedReason?: string;
}

export type AiNoteActionKind = "create" | "append" | "replace" | "delete" | "read";

export type AiNoteActionStatus =
  | "executed"
  | "pending_approval"
  | "rejected"
  | "undone"
  | "error";

export interface AiNoteActionRecord {
  id: string;
  kind: AiNoteActionKind;
  status: AiNoteActionStatus;
  noteId?: string | null;
  title: string;
  content?: string;
  tags?: string[];
  pinned?: boolean | null;
  summary?: string | null;
  error?: string | null;
}

export interface GroupChatMessage {
  id: string;
  remoteId?: string | null;
  role: "user" | "assistant" | string;
  sender: AccountKey | null;
  senderName: string;
  content: string;
  createdAtMs: number;
  status: GroupReplyStatus;
  targets: AccountKey[];
  error: string | null;
  stageLabel?: string | null;
  hopDepth?: number;
  autoRoutedChannel?: string | null;
  media?: GroupMediaAttachment[];
  pendingApproval?: DirectApprovalRequest | null;
  noteActions?: AiNoteActionRecord[];
  replyToId?: string | null;
  task?: {
    userMsgId: string;
    kind: "reply" | "a2a_relay" | "commander_plan" | "commander_worker" | "commander_summary";
    submissionUnconfirmed?: boolean;
    dotReceipt?: object;
    awaitDispatch?: boolean;
    hasDispatch?: boolean;
  };
}

/** H08-R2：项目（群）级岗位人设配置——隔离存储的所有者受信配置，与成员笔记彻底分离。 */
export interface GroupPersonaConfig {
  member: AccountKey;
  personaId: string;
  body: string;
  updatedAtMs?: number;
}

export interface GroupChatRecord {
  id: string;
  name: string;
  members: AccountKey[];
  createdAtMs: number;
  messages: GroupChatMessage[];
  sharedContext: string;
  sharedSkills: GroupSharedSkill[];
  memberRoles: GroupMemberRole[];
  personaConfigs?: GroupPersonaConfig[];
  workflowMode?: GroupWorkflowMode;
  maxRelayHops?: number;
  commander?: AccountKey | null;
  threadBindings?: GroupThreadBinding[];
  crossMemberContext?: boolean;
  allowRelayReturn?: boolean;
  maxRevisitsPerMember?: number;
  taskCards?: GroupTaskCard[];
  relayTemplates?: GroupRelayTemplate[];
  automation?: GroupAutomationConfig;
}

export interface NoteRecord {
  id: string;
  title: string;
  content: string;
  tags?: string[];
  pinned: boolean;
  sourceLabel?: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CueDirectChatRecord {
  providerId?: ProviderId | null;
  accountUuid: string;
  threadUrl?: string | null;
  activeTopicId?: string | null;
  activeTopicTitle?: string | null;
  archivedTopics?: DirectChatTopic[];
  messages: GroupChatMessage[];
}

export interface CloudAccountSnapshot {
  loggedIn: boolean;
  serverUrl: string;
  userId: string;
  username: string;
  deviceId: string;
  plan: string;
  planExpiresAtMs: number;
  maxDevices: number;
  loggedInAtMs: number;
  isOfficial: boolean;
}

export interface CloudAccountDevicesResponse {
  username: string;
  plan: string;
  planExpiresAtMs: number;
  maxDevices: number;
  devices: SelfHostedDeviceInfo[];
}

export interface ProLicenseStatusSnapshot {
  enforced: boolean;
  active: boolean;
  mode: "licensed" | "preview" | "locked" | string;
  deviceId: string;
  plan?: string | null;
  subject?: string | null;
  expiresAtMs?: number | null;
  features: string[];
  error?: string | null;
  policyNotice?: string | null;
}

export interface AccountPageError {
  providerId: ProviderId;
  uuid: string;
  message: string;
}

export interface ManagerSnapshot {
  platform: string;
  providers: ProviderInfo[];
  accounts: AccountRecord[];
  selectedProviderId: ProviderId;
  activeAccount: AccountKey | null;
  switchingAccount: AccountKey | null;
  warmAccounts: AccountKey[];
  lastCommitted: AccountKey | null;
  pendingCleanup: AccountKey[];
  conflicts: ConflictItem[];
  notice: string | null;
  modalActive: boolean;
  settings: AppSettings;
  globalShortcutActive: boolean;
  globalShortcutError: string | null;
  groupChats: GroupChatRecord[];
  historyStarts?: Record<string, number>;
  activeGroupId: string | null;
  externalAgents: ExternalAgentRecord[];
  cueDirectChats?: CueDirectChatRecord[];
  proxyPools?: ProxyPool[];
  accountErrors?: AccountPageError[];
  cueBrowserWaitingUuid?: string | null;
  harkBrowserWaitingUuid?: string | null;
  dotBrowserWaitingUuid?: string | null;
  dotOauthAuthorizeUrl?: string | null;
  officialRelayUrl?: string | null;
  officialServerUrl?: string | null;
  protocolCaptureEnabled?: boolean;
  customProviders?: CustomProviderRecord[];
  promptTemplates?: PromptTemplate[];
  notes?: NoteRecord[];
  selfHostedSyncStatus?: SelfHostedSyncStatus;
  localDeviceId?: string;
  localDeviceName?: string;
  remoteHosts?: RemoteHostPresence[];
  remoteControlSyncAllowed?: boolean;
  cloudAccount?: CloudAccountSnapshot;
  seatLoginEvidenceInbox?: unknown[];
  teamTemplates?: TeamTemplate[];
  roleMethods?: RoleMethod[];
  workOrders?: WorkOrder[];
  decisions?: DecisionRecord[];
  approvalGrants?: ApprovalGrant[];
  approvalActions?: ApprovalActionRecord[];
  approvalEvents?: ApprovalEvent[];
  toolRegistry?: ToolRegistryEntry[];
  gatewayUpstreams?: GatewayUpstream[];
  teamUsers?: TeamUser[];
  teamSession?: TeamSession | null;
  teamAudit?: TeamAuditEntry[];
  teamPositions?: TeamPosition[];
  prismMembers?: PrismMember[];
  homeTodos?: HomeTodo[];
  activityPrefs?: ActivityPrefs;
  projectCardPrefs?: ProjectCardPrefs;
  calendarEvents?: CalendarEvent[];
  teamSeatDirectory?: TeamSeatView[];
  teamNonSensitiveSync?: boolean;
}

// ---------------- 折光可编辑实体（后端并行契约，字段 camelCase，缺失时前端兜底） ----------------
/** AI 成员（可自定义编辑；为空时前端用 PRISM_ROLES 兜底映射）。 */
export interface PrismMember {
  id: string;
  name: string;
  title: string;
  positionId: string;
  avatarChar: string;
  account: AccountKey | null;
  methodEnabled: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

/** 工作台手动待办（与未完成工单合并显示，手动在前按 sortOrder）。 */
export interface HomeTodo {
  startAtMs?: number;
  priority?: number | null;
  id: string;
  title: string;
  dueAtMs: number;
  positionId: string;
  done: boolean;
  sortOrder: number;
  createdAtMs: number;
  updatedAtMs: number;
}

/** 团队动态偏好：动态 id = `${groupId}:${msgId}`。 */
export interface ActivityPrefs {
  hiddenIds: string[];
  pinnedIds: string[];
  clearedBeforeMs: number;
}

/** 最近项目卡偏好：customNames 只改显示名不改群名，hiddenGroupIds 只移除卡不删群。 */
export interface CalendarEvent {
  id: string;
  title: string;
  startAtMs: number;
  endAtMs: number;
  note: string;
  positionId: string;
  remindBeforeMins: number;
}

export interface ProjectCardPrefs {
  hiddenGroupIds: string[];
  customNames: Record<string, string>;
  order: string[];
}

// ---------------- 团队账号（后端契约，字段可能缺失，前端防御渲染） ----------------
export type TeamRole = "admin" | "member" | "readonly";

export interface TeamUser {
  id: string;
  username: string;
  displayName: string;
  role: TeamRole;
  disabled: boolean;
  projectIds: string[];
  positions: string[];
  createdAtMs: number;
  lastLoginAtMs: number;
}

export interface TeamSession {
  username: string;
  displayName: string;
  role: TeamRole;
  projectIds: string[];
  positions: string[];
  serverTeamId?: string;
}

/** 岗位（权限第二维）：tools/orderTypes 为空=不限；canApprove=可审结，canDispatch=可派活。 */
export interface TeamPosition {
  id: string;
  name: string;
  tools: string[];
  orderTypes: string[];
  canApprove: boolean;
  canDispatch: boolean;
}

export interface TeamAuditEntry {
  id: string;
  tsMs: number;
  username: string;
  action: string;
  detail: string;
}

/** team_save_user 入参：新建 id 为空串、password 为初始密码；编辑 password 空串=不改密码。 */
export interface TeamUserInput {
  id: string;
  username: string;
  displayName: string;
  role: TeamRole;
  password: string;
  disabled: boolean;
  projectIds: string[];
  positions: string[];
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseNotes: string;
  pubDate: string | null;
  downloadUrl: string | null;
  sha256: string | null;
  filename: string | null;
  size: number | null;
  releasePageUrl: string;
}

export interface UpdateProgressEvent {
  stage: string;
  downloaded: number;
  total: number | null;
  percent: number | null;
  message: string;
}

export interface InstallUpdateOutcome {
  status: string;
  message: string;
}

export interface DownloadNoticeEvent {
  id: number;
  filename: string;
  status: "started" | "completed" | "failed";
  error?: string | null;
}

export interface ExportSyncBundleResponse {
  filename: string;
  savedPath: string | null;
  downloadId: number | null;
  bundleJson: string;
  accountCount: number;
  cookieAccountCount: number;
}

export interface SyncImportSummary {
  addedAccounts: number;
  updatedAccounts: number;
  importedCookieAccounts: number;
  skippedCookieAccounts: number;
  mergedGroups: number;
  mergedExternalAgents: number;
  mergedProxyPools?: number;
}

export interface ImportSyncBundleResponse {
  snapshot: ManagerSnapshot;
  summary: SyncImportSummary;
}

export interface LanSyncShareInfo {
  mode?: "lan" | "relay";
  relayUrl?: string | null;
  address: string;
  passphrase: string;
  syncUri: string;
  qrSvg: string;
  expiresAtMs: number;
  maxDownloads: number;
  accountCount: number;
  cookieAccountCount: number;
}

export interface ScanQrResult {
  content: string;
  cancelled: boolean;
}

export interface CloudSyncTestResult {
  ok: boolean;
  remoteUrl: string;
  fileExists: boolean;
  resolvedGistId?: string | null;
  message: string;
}

export interface CloudSyncPushResult {
  remoteUrl: string;
  resolvedGistId?: string | null;
  accountCount: number;
  cookieAccountCount: number;
  sizeBytes: number;
}

export interface CloudSyncConfigQrResult {
  configUri: string;
  qrSvg: string;
}

export interface WebDavTestResult {
  ok: boolean;
  remoteUrl: string;
  fileExists: boolean;
  message: string;
}

export interface WebDavPushResult {
  remoteUrl: string;
  accountCount: number;
  cookieAccountCount: number;
  sizeBytes: number;
}

// ---- Top3+四项（折光团队/工单/工具注册表/网关上游，契约 top3-contract.md） ----
export interface TeamRoleSlot {
  roleId: string;
  name: string;
  title: string;
}

export interface TeamTemplate {
  id: string;
  name: string;
  roles: TeamRoleSlot[];
  workflowMode: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RoleMethod {
  roleId: string;
  id: string;
  name: string;
  action: string;
  enabled: boolean;
}

export type WorkOrderStatus = "pending" | "in_progress" | "paused" | "done" | "failed";

export type DecisionResult = "adopt" | "revise" | "reject" | "hold" | "reopen";
export interface DecisionPlan {
  groupId: string;
  executor: AccountKey;
  reviewer: AccountKey;
  metric: string;
  baseline: string;
  hours: number;
  analysisOnly: boolean;
}
export interface DecisionScopeBinding {
  target: string;
  actions: string[];
  createdAtMs: number;
  expiresAtMs: number;
  revokedAtMs: number;
  revokeReason: string;
}
export interface DecisionCycle {
  labPeer?: {key:AccountKey; label:string; replyId:string};
  events?: {atMs:number; action:string; replyId:string; phase:DecisionCycle["phase"]; problem:string}[];
  evidence?: "reported" | "sample_checked" | "operator_checked";
  plan: DecisionPlan;
  actor: string;
  executorLabel: string;
  reviewerLabel: string;
  phase: "executing"|"observing"|"reviewing"|"needs_evidence"|"blocked"|"reviewed"|"stopped";
  executionId: string;
  reviewId: string;
  receipt: string;
  review: string;
  problem: string;
  nextId: string;
  dueMs: number;
  updatedMs: number;
  grantMs: number;
  decisionScope?: DecisionScopeBinding;
  grantRuleId?: string;
  automatic: boolean;
}
export interface DecisionRecord {
  sourceMember?: AccountKey;
  cycle?: DecisionCycle;
  id: string;
  submittedBy: string;
  createdAtMs: number;
  groupId: string | null;
  sourceId: string | null;
  brief: { title:string; area:string; evidence:string; proposal:string; impact:string; question:string };
  history: { result: DecisionResult; by:string; atMs:number; note:string }[];
}

export interface TaskSchedule {
  startAtMs: number;
  dueAtMs: number;
  priority: number | null;
}

export interface WorkOrder {
  schedule?: TaskSchedule;
  id: string;
  dedupeKey: string;
  title: string;
  content: string;
  sourceKind: "group" | "direct";
  groupId: string | null;
  account: AccountKey | null;
  status: WorkOrderStatus;
  workflowMode: string | null;
  rootMsgId: string | null;
  decisionId?: string;
  ruleVersion?: string;
  storeId?: string;
  platform?: string;
  lastError: string | null;
  position?: string | null;
  orderType?: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}


// ---------------- H48 工单范围自动审批（仅追踪事实，不保存凭据） ----------------
export type ApprovalGrantStatus = "active" | "revoked" | "completed";
export type ApprovalActionStatus =
  | "reserved" | "decision_sent" | "already_processed" | "failed" | "result_unknown" | "blocked" | "cancelled";
export type ApprovalEventKind =
  | "grant_created" | "grant_revoked" | "grant_handoff" | "grant_completed"
  | "auto_allow_once" | "duplicate_held" | "manual_required" | "supplement_required"
  | "scope_rejected" | "decision_result_unknown" | "decision_failed";

export interface ApprovalHandoff {
  atMs: number;
  fromSeatId: string;
  toSeatId: string;
  fromAccount: AccountKey | null;
  toAccount: AccountKey | null;
  by: string;
  reason: string;
}

export interface ApprovalGrant {
  id: string;
  decisionId: string;
  ruleVersion: string;
  workOrderId: string;
  subtaskId: string;
  groupId: string | null;
  seatId: string;
  account: AccountKey | null;
  accountAlias: string;
  storeId: string;
  platform: string;
  tools: string[];
  resources: string[];
  /** Narrow business actions. publish is rejected by the H48 backend even if present. */
  actions: string[];
  /** Must be false for H48: publishing/deployment is never auto-approved. */
  publishAllowed: boolean;
  /** True only when the principal explicitly included customer-facing send in this narrow grant. */
  externalSendAllowed: boolean;
  validFromMs: number;
  expiresAtMs: number;
  maxActions: number;
  usedActions: number;
  status: ApprovalGrantStatus;
  createdBy: string;
  createdAtMs: number;
  updatedAtMs: number;
  revokedAtMs: number;
  revokeReason: string;
  handoffs: ApprovalHandoff[];
}

export interface ApprovalGrantInput {
  id: string;
  decisionId: string;
  ruleVersion: string;
  workOrderId: string;
  subtaskId: string;
  groupId: string | null;
  seatId: string;
  account: AccountKey | null;
  accountAlias: string;
  storeId: string;
  platform: string;
  tools: string[];
  resources: string[];
  actions: string[];
  publishAllowed: boolean;
  externalSendAllowed: boolean;
  validFromMs: number;
  expiresAtMs: number;
  maxActions: number;
}

export interface ApprovalActionRecord {
  actionKey: string;
  approvalId: string;
  requestDedupeId: string;
  grantId: string;
  decisionId: string;
  ruleVersion: string;
  workOrderId: string;
  subtaskId: string;
  seatId: string;
  account: AccountKey | null;
  accountAlias: string;
  storeId: string;
  platform: string;
  tool: string;
  action: string;
  resource: string;
  decision: string;
  status: ApprovalActionStatus;
  firstSeenMs: number;
  lastSeenMs: number;
  deviceId: string;
  protocolStatus: number;
  unknownRechecks?: number;
  resultNote: string;
}

export interface ApprovalEvent {
  id: string;
  atMs: number;
  kind: ApprovalEventKind;
  grantId: string;
  decisionId: string;
  ruleVersion: string;
  workOrderId: string;
  approvalId: string;
  actionKey: string;
  actor: string;
  deviceId: string;
  outcome: string;
  reason: string;
  supplementDelta: string[];
  targetAlias: string;
  tool: string;
  action: string;
  storeId: string;
}

/**
 * H48-B minimal invocation contract for H48-C/mainline integrators.
 * Runtime implementations are the Tauri commands with the same snake_case names;
 * callers must reuse these commands instead of interpreting page/model text as approval.
 *
 * Required order: bind trusted work-order facts with setWorkOrderApprovalScope,
 * then let the principal/admin create a narrow grant. Backend validation rejects
 * publish/deployment scopes outright; identity verification and system authorization
 * always remain manual. Times are epoch milliseconds (UTC instant, independent of
 * device timezone). Grant scopes are immutable: use a new decision/rule version
 * instead of widening an existing grant.
 */
export interface H48ApprovalContract {
  setWorkOrderApprovalScope(args: {
    workOrderId: string;
    decisionId: string;
    ruleVersion?: string | null;
    storeId?: string | null;
    platform?: string | null;
  }): Promise<ManagerSnapshot>;
  upsertApprovalGrant(args: { input: ApprovalGrantInput }): Promise<ManagerSnapshot>;
  revokeApprovalGrant(args: { grantId: string; reason?: string | null }): Promise<ManagerSnapshot>;
  handoffApprovalGrant(args: {
    grantId: string;
    toSeatId: string;
    toAccount?: AccountKey | null;
    reason?: string | null;
  }): Promise<ManagerSnapshot>;
  completeApprovalGrant(args: { grantId: string; reason?: string | null }): Promise<ManagerSnapshot>;
}

export type ToolKind = "mcp_stdio" | "mcp_http" | "cli";

export interface ToolRegistryEntry {
  id: string;
  name: string;
  kind: ToolKind;
  command: string;
  argsTemplate: string[];
  url: string;
  workdir: string | null;
  env: Record<string, string>;
  timeoutSecs: number;
  enabled: boolean;
  note: string;
  allowedPositions?: string[]; // 空/缺失=全员可用
}

export interface GatewayUpstream {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  modelMap: Record<string, string>;
  enabled: boolean;
}

export interface RunRegistryToolResult {
  ok: boolean;
  output: string;
  error: string | null;
}
