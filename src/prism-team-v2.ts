// 团队 V2 生效能力：岗位名册、项目人设加载核查、保存回读验证、旧标签/旧分工迁移、
// 原生人设注入去重、06 代班旁聊纪律、事件触发的岗位复盘与排班去重。
// 全部文案为本模块新写的通用岗位说明（简体中文、脱敏），不复制任何原始提示词，
// 不含个人信息、账号资料或凭据。技能/工作流只按既有索引引用，不内联复制方法正文。

import type { GroupMemberRole, ManagerSnapshot, PrismMember, WorkOrder } from "./types";
// 本模块只做纯函数与渲染字符串，不依赖 prism-team 的运行时函数；
// 成员解析（effectivePrismMembers）一律由调用方传入，避免与 prism-team 形成循环依赖。

const esc = (v: unknown): string =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------------------------------------------------------------------------
// 一、V2 岗位名册（业务职责维度；权限维度仍以后端 TeamPosition 为准）
// ---------------------------------------------------------------------------

export interface TeamV2Position {
  id: string;
  title: string;
  /** 对应的既有权限岗位 id（team_accounts::TEAM_POSITIONS），无对应时为空字符串。 */
  permissionPosition: string;
  /** 通用职责要点（新写、脱敏；非原始提示词）。 */
  duties: string[];
  /** 按需引用的既有岗位方法索引（roleMethods 的 roleId），仅索引不内联。 */
  skillIndex: string[];
}

export const TEAM_V2_POSITIONS: TeamV2Position[] = [
  {
    id: "v2-duty-manager",
    title: "运营值班经理",
    permissionPosition: "ops-executor",
    duties: [
      "按班次核对五店经营读数与任务进展，异常情况先记录事实再升级",
      "交接班写清在途事项、截止时间和下一步核验点",
    ],
    skillIndex: [],
  },
  {
    id: "v2-shh-manager",
    title: "苏杭汇经营店长",
    permissionPosition: "ops-executor",
    duties: [
      "负责苏杭汇来客与经营宝读数的本人实调核验，按店按业务日归档",
      "双店口径按异常处理流程升级，不自行合并分摊",
    ],
    skillIndex: [],
  },
  {
    id: "v2-independent-review",
    title: "独立主审",
    permissionPosition: "reviewer",
    duties: [
      "与执行人不同账号独立复核，不审自己经手的材料",
      "复核结论标注依据与缺口，证据不足时退回补证",
    ],
    skillIndex: ["audit"],
  },
  {
    id: "v2-shh-editor",
    title: "苏杭汇内容主编",
    permissionPosition: "copy",
    duties: [
      "把已核事实转成苏杭汇的选题、文案与发布建议，标清待确认口径",
      "跨店引用须回到原店原件，不套用他店素材",
    ],
    skillIndex: ["copy", "red"],
  },
  {
    id: "v2-growth-research",
    title: "市场情报与增长研究",
    permissionPosition: "growth",
    duties: [
      "交叉核对公开资料与日期，注明来源、不确定性和复核路径",
      "区分已验证内容、单方说法与待查线索",
    ],
    skillIndex: ["social"],
  },
  {
    id: "v2-content-producer",
    title: "营销策划与内容制片",
    permissionPosition: "film",
    duties: [
      "掌握选题到成片的节奏与依赖，不包办下游岗位的准备工作",
      "每次对照只改变一个变量，明确要观察的动作",
    ],
    skillIndex: ["film", "edit"],
  },
  {
    id: "v2-jng-manager",
    title: "江南公社运营店长",
    permissionPosition: "ops-executor",
    duties: ["负责江南公社三平台经营读数与素材归档，异常升级值班经理"],
    skillIndex: [],
  },
  {
    id: "v2-hyj-manager",
    title: "海屿季运营店长",
    permissionPosition: "ops-executor",
    duties: ["负责海屿季抖音经营读数与素材归档，异常升级值班经理"],
    skillIndex: [],
  },
  {
    id: "v2-zxg-manager",
    title: "芝小官运营店长",
    permissionPosition: "ops-executor",
    duties: ["负责芝小官抖音经营读数与素材归档，异常升级值班经理"],
    skillIndex: [],
  },
  {
    id: "v2-ops-director",
    title: "运营总监",
    permissionPosition: "director",
    duties: [
      "定基线、目标、截止与止损条件，区分并行与依赖",
      "每个交件有唯一责任人，到期按同口径复盘并提一个可验证改动",
    ],
    skillIndex: ["lead"],
  },
  {
    id: "v2-visual-director",
    title: "视觉设计与美术指导",
    permissionPosition: "visual",
    duties: [
      "提出视觉层级调整时说明需要保留的原素材",
      "生图核验主体数量、构图、品牌与规格，交回原图",
    ],
    skillIndex: ["visual"],
  },
  {
    id: "v2-counter-research",
    title: "行业趋势与反方研究",
    permissionPosition: "growth",
    duties: [
      "主动提出可能推翻当前判断的外部趋势或反例",
      "追溯原始发布者与实际时间，转载合并去重",
    ],
    skillIndex: ["social"],
  },
];

export function teamV2Position(id: string): TeamV2Position | undefined {
  return TEAM_V2_POSITIONS.find((p) => p.id === id);
}

// ---------------------------------------------------------------------------
// 二、席位人设（折光内置林岚、Dot/Grok 项目专用、商家经营、06 代班）
// ---------------------------------------------------------------------------

export type PersonaChannel = "sidechat" | "main" | "group";

export interface TeamV2Persona {
  /** 人设 id，同时是注入去重标记的一部分。 */
  id: string;
  /** 对应的成员库 roleId（[prism-role:x] 与 roleMethods.role_id 对齐）。 */
  memberRoleId: string;
  defaultName: string;
  defaultTitle: string;
  /** 成员落库时应带的权限岗位 id；空串表示无对应岗位（待人工确认）。 */
  positionId: string;
  dutyLines: string[];
  styleNote: string;
  memoryNote: string;
  permissionNote: string;
  /** 按需引用的既有方法索引（roleId 维度）；注入时只带索引引用。 */
  skillIndex: string[];
  /** 允许注入的通道；deputy-06 仅专用旁聊。 */
  channels: PersonaChannel[];
}

export const TEAM_V2_PERSONAS: TeamV2Persona[] = [
  {
    id: "linlan",
    memberRoleId: "lead",
    defaultName: "林岚",
    defaultTitle: "运营总监",
    positionId: "director",
    dutyLines: [
      "日常统筹：先核门店、时段与目标，再给可执行结论",
      "多人任务标清依赖、交付人与验收条件，按实际回件汇总",
      "未收回执先查状态，避免重复执行",
    ],
    styleNote: "结论先行，口径一致，未知项写待核",
    memoryNote: "按项目记忆已核事实与拍板结果，引用时注明出处",
    permissionNote: "未经授权不改投放、不调价、不外发",
    skillIndex: ["lead"],
    channels: ["main", "group", "sidechat"],
  },
  {
    id: "strategy-dot",
    memberRoleId: "strategy-dot",
    defaultName: "Dot",
    defaultTitle: "跨项目统筹与视觉创意",
    positionId: "director",
    dutyLines: [
      "跨项目统筹时先核已完成与在途任务，避免重复派发",
      "生图使用已授权原生能力，核主体数量、构图、品牌、规格并交回原图",
    ],
    styleNote: "先给优先级、责任岗位与验收标准",
    memoryNote: "跨项目仅协调已授权的任务状态",
    permissionNote: "不可操控电脑",
    skillIndex: ["visual"],
    channels: ["main", "group", "sidechat"],
  },
  {
    id: "research-grok",
    memberRoleId: "research-grok",
    defaultName: "Grok",
    defaultTitle: "独立研究与反方核查",
    positionId: "growth",
    dutyLines: [
      "交叉核对公开资料、日期与反例，注明来源及不确定性",
      "区分已验证内容、单方说法与待查线索，附复核路径",
    ],
    styleNote: "独立研究，供主审复查",
    memoryNote: "追溯原始发布者与实际时间，转载合并去重",
    permissionNote: "不代替主审下结论",
    skillIndex: ["social"],
    channels: ["main", "group", "sidechat"],
  },
  {
    id: "merchant-ops",
    memberRoleId: "merchant-ops",
    defaultName: "商家经营",
    defaultTitle: "运营值班经理",
    positionId: "ops-executor",
    dutyLines: [
      "列出门店后台应核对的筛选范围、缺失字段或分母",
      "本人实调与转发附件分开记录，回执回到原群",
    ],
    styleNote: "按任务号、席位、授权设备、店号、平台、业务日核验",
    memoryNote: "经营正式入账以已核批次为准，预估不入账",
    permissionNote: "只用已授权工具与脱敏字段，失败显式阻断",
    skillIndex: [],
    channels: ["main", "group", "sidechat"],
  },
  {
    id: "deputy-06",
    memberRoleId: "deputy-06",
    defaultName: "06 代班",
    defaultTitle: "总控代班（专用旁聊）",
    positionId: "",
    dutyLines: [
      "林岚不可用时在专用旁聊代班，事后交还并留下交接记录",
      "不进入主聊与群聊，不承担创作与执行",
    ],
    styleNote: "代班范围以当次交接记录为限",
    memoryNote: "代班结束后不再保留执行权",
    permissionNote: "仅专用旁聊；主聊、群聊一律拒绝",
    skillIndex: [],
    channels: ["sidechat"],
  },
];

export function teamV2Persona(id: string): TeamV2Persona | undefined {
  return TEAM_V2_PERSONAS.find((p) => p.id === id || p.memberRoleId === id);
}

// ---------------------------------------------------------------------------
// 三、加载核查（核现有入口及持久岗位加载）
// ---------------------------------------------------------------------------

/** 基线 src-tauri/prism/AGENTS.md 实际含有的岗位手册段落（契约镜像，证据见测试夹具）。 */
export const TEAM_V2_HANDBOOK_MIRROR: string[] = [
  "common", "lead", "copy", "audit", "social", "red", "visual", "product",
  "film", "edit", "motion", "merchant-ops", "strategy-dot", "research-grok", "decision",
];

/** 后端 default_prism_members 只播种的十个 roleId（prism_team.rs ROLE_DEFS 契约镜像）。 */
export const TEAM_V2_SEEDED_ROLE_MIRROR: string[] = [
  "lead", "audit", "copy", "social", "red", "visual", "film", "edit", "product", "motion",
];

export type PersonaLoadStatus =
  | "loaded" // 成员库已存在且岗位正确
  | "loaded-custom-name" // 已存在且用户自定义了名称（保留）
  | "missing-member" // 手册/下游引用存在但成员从未播种
  | "position-broken" // 成员存在但岗位为空或与人设要求不符
  | "handbook-missing"; // 成员存在但后端手册没有对应段落

export interface PersonaLoadReport {
  persona: TeamV2Persona;
  status: PersonaLoadStatus;
  memberId: string;
  memberName: string;
  detail: string;
}

/**
 * 核查每个必备席位人设的持久加载状态。只读，不改任何数据。
 * 判定依据：成员库实际记录 + 后端播种/手册契约镜像。匿名同名不错认：
 * 只按 memberRoleId / member.id 匹配，不按显示名猜测。
 * deputy-06 是专用旁聊纪律人设，不属于成员库席位，不参与加载核查与播种。
 */
export function analyzeTeamV2Loading(members: PrismMember[]): PersonaLoadReport[] {
  return TEAM_V2_PERSONAS.filter((persona) => persona.id !== "deputy-06").map((persona) => {
    // 只按成员 id 严格匹配；memberRoleId 会按岗位反查（如 growth→social），用于身份认定会错认。
    const member = members.find((m) => m.id === persona.memberRoleId);
    const base = { persona, memberId: member?.id ?? "", memberName: member?.name ?? "" };
    if (!member) {
      const seeded = TEAM_V2_SEEDED_ROLE_MIRROR.includes(persona.memberRoleId);
      return {
        ...base,
        status: "missing-member" as const,
        detail: seeded
          ? "后端默认播种包含该席位但成员库缺失，可能被人为删除"
          : "岗位手册已含该席位但默认播种不含，成员库从未加载",
      };
    }
    if (!TEAM_V2_HANDBOOK_MIRROR.includes(persona.memberRoleId)) {
      return { ...base, status: "handbook-missing" as const, detail: "成员存在，但后端岗位手册无对应段落，注入时无身份口径" };
    }
    if (persona.positionId && member.positionId !== persona.positionId) {
      return {
        ...base,
        status: "position-broken" as const,
        detail: member.positionId
          ? `岗位为「${member.positionId}」，与人设要求「${persona.positionId}」不符`
          : "岗位为空（后端 fallback 对未播种席位写入空岗位），权限与方法归属失效",
      };
    }
    const customized = member.name.trim() !== persona.defaultName;
    return {
      ...base,
      status: customized ? ("loaded-custom-name" as const) : ("loaded" as const),
      detail: customized ? `已加载，用户自定义名称「${member.name.trim()}」保持不变` : "已加载且岗位正确",
    };
  });
}

// ---------------------------------------------------------------------------
// 四、保存回读验证（save-readback evidence）
// ---------------------------------------------------------------------------

export interface RoundtripResult {
  ok: boolean;
  lost: string[];
  changed: string[];
}

/**
 * 按后端 serde camelCase 形状模拟序列化→解析→比较，验证成员字段在
 * 保存-回读链路不丢失。devicename 同步合并（team_sync）按 updatedAtMs 取新，
 * 回读验证是保存动作的必要证据，但不是实机写库的替代品。
 */
export function validateMemberRoundtrip(member: PrismMember): RoundtripResult {
  const wire = {
    id: member.id,
    name: member.name,
    title: member.title,
    positionId: member.positionId,
    avatarChar: member.avatarChar,
    account: member.account ?? null,
    methodEnabled: member.methodEnabled !== false,
    createdAtMs: Number(member.createdAtMs) || 0,
    updatedAtMs: Number(member.updatedAtMs) || 0,
  };
  const parsed = JSON.parse(JSON.stringify(wire)) as typeof wire;
  const lost: string[] = [];
  const changed: string[] = [];
  const keys = Object.keys(wire) as (keyof typeof wire)[];
  for (const k of keys) {
    if (!(k in parsed)) {
      lost.push(k);
    } else if (JSON.stringify(parsed[k]) !== JSON.stringify(wire[k])) {
      changed.push(k);
    }
  }
  for (const required of ["id", "name", "positionId", "updatedAtMs"] as const) {
    if (parsed[required] === undefined || parsed[required] === null) {
      if (!lost.includes(required)) lost.push(required);
    }
  }
  // 后端 serde 形状之外的额外字段不会持久化，必须显式报告而不是静默吞掉。
  const wireKeys = new Set(Object.keys(wire));
  for (const extra of Object.keys(member as unknown as Record<string, unknown>)) {
    if (!wireKeys.has(extra) && !lost.includes(extra)) lost.push(extra);
  }
  return { ok: lost.length === 0 && changed.length === 0, lost, changed };
}

// ---------------------------------------------------------------------------
// 五、旧标签/旧分工迁移（非破坏性；自定义名称永远保留）
// ---------------------------------------------------------------------------

/** 后端 ROLE_DEFS 旧默认头衔（契约镜像）。只有完全一致才视为"未自定义"。 */
export const TEAM_V2_LEGACY_TITLES: Record<string, string> = {
  lead: "部门总监",
  audit: "独立主审",
  copy: "策略文案",
  social: "研究增长",
  red: "小红书编辑",
  visual: "视觉设计",
  film: "影视导演",
  edit: "剪辑声音",
  product: "产品体验",
  motion: "动效演示",
};

/** 旧角色 → V2 对齐头衔的无歧义映射；不在表内的一律交人工，不自动改。 */
export const TEAM_V2_RETITLE_MAP: Record<string, string> = {
  lead: "运营总监",
};

export type MigrationAction =
  | { kind: "retitle"; memberId: string; from: string; to: string }
  | { kind: "fix-position"; memberId: string; from: string; to: string }
  | { kind: "keep-custom"; memberId: string; note: string }
  | { kind: "needs-decision"; memberId: string; note: string }
  | { kind: "already-aligned"; memberId: string; note: string };

export interface MigrationPlan {
  actions: MigrationAction[];
  /** 可安全自动应用的成员更新（不含 needs-decision 与 keep-custom）。 */
  updates: PrismMember[];
}

/**
 * 生成 V2 对齐迁移计划。规则：
 * - 自定义名称永不动摇；自定义头衔（不等于旧默认）同样保留并记 keep-custom；
 * - 头衔仍是旧默认且在无歧义映射表内 → retitle；
 * - 席位人设要求岗位而成员岗位为空/不符 → fix-position（仅 merchant-ops /
 *   strategy-dot / research-grok 等无歧义席位；其余进 needs-decision）；
 * - 不在映射表内的旧默认头衔 → needs-decision，绝不自动改。
 */
export function planTeamV2Migration(members: PrismMember[], now = Date.now()): MigrationPlan {
  const actions: MigrationAction[] = [];
  const updates: PrismMember[] = [];
  for (const m of members) {
    // 严格按成员 id 匹配人设；按岗位反查会错认（如 growth 岗位成员被当成 research-grok）。
    const persona = TEAM_V2_PERSONAS.find((p) => p.memberRoleId === m.id);
    const legacyTitle = TEAM_V2_LEGACY_TITLES[m.id] ?? "";
    const isLegacyTitle = legacyTitle !== "" && m.title === legacyTitle;
    const isCustomTitle = legacyTitle !== "" && m.title !== legacyTitle;
    let working: PrismMember = { ...m };
    let touched = false;

    if (isCustomTitle) {
      actions.push({ kind: "keep-custom", memberId: m.id, note: `头衔「${m.title}」为用户自定义，保留` });
    } else if (isLegacyTitle) {
      const mapped = TEAM_V2_RETITLE_MAP[m.id];
      if (mapped) {
        actions.push({ kind: "retitle", memberId: m.id, from: m.title, to: mapped });
        working = { ...working, title: mapped };
        touched = true;
      } else {
        actions.push({ kind: "needs-decision", memberId: m.id, note: `旧默认头衔「${m.title}」无无歧义 V2 映射，待主理人确认` });
      }
    }

    if (persona && persona.positionId && m.positionId !== persona.positionId) {
      actions.push({ kind: "fix-position", memberId: m.id, from: m.positionId || "（空）", to: persona.positionId });
      working = { ...working, positionId: persona.positionId };
      touched = true;
    }

    if (touched) {
      updates.push({ ...working, updatedAtMs: now });
    } else if (!isCustomTitle && !isLegacyTitle) {
      actions.push({ kind: "already-aligned", memberId: m.id, note: "非播种角色或已对齐，无需迁移" });
    }
  }
  return { actions, updates };
}

/** 缺失人设的补齐记录（用户触发、逐个落库；不是静默播种）。deputy-06 纪律人设永不落库为普通成员。 */
export function buildMissingPersonaMembers(members: PrismMember[], now = Date.now()): PrismMember[] {
  const reports = analyzeTeamV2Loading(members);
  return reports
    .filter((r) => r.status === "missing-member" && r.persona.channels.includes("main"))
    .map((r) => ({
      id: r.persona.memberRoleId,
      name: r.persona.defaultName,
      title: r.persona.defaultTitle,
      positionId: r.persona.positionId,
      avatarChar: Array.from(r.persona.defaultName)[0] ?? "成",
      account: null,
      methodEnabled: true,
      createdAtMs: now,
      updatedAtMs: now,
    }));
}

// ---------------------------------------------------------------------------
// 六、注入去重与通道纪律（原生已配不重复注入；06 仅旁聊；暂停不重启）
// ---------------------------------------------------------------------------

export const PERSONA_MARK_PREFIX = "[prism-persona:v1:";

export function personaMark(personaId: string): string {
  return `${PERSONA_MARK_PREFIX}${personaId}]`;
}

/** 从任意上下文本提取已配置人设标记（sharedContext / memberRoles / 手册片段）。 */
export function extractPersonaMarks(text: string): string[] {
  const out = new Set<string>();
  const re = /\[prism-persona:v1:([a-z0-9-]{1,64})\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.add(m[1]);
  return [...out];
}

export type InjectionDecision =
  | { personaId: string; decision: "inject"; reason: string }
  | { personaId: string; decision: "skip-native-present"; reason: string }
  | { personaId: string; decision: "skip-method-disabled"; reason: string }
  | { personaId: string; decision: "blocked-06-channel"; reason: string }
  | { personaId: string; decision: "skip-duplicate-in-plan"; reason: string }
  | { personaId: string; decision: "skip-temporary-recruit"; reason: string }
  | { personaId: string; decision: "skip-no-member-entry"; reason: string }
  | { personaId: string; decision: "blocked-unknown-persona"; reason: string };

export interface InjectionInput {
  personaId: string;
  channel: PersonaChannel;
  /** 目标会话现有文本（sharedContext、memberRoles、已注入段落合并）。 */
  existingContext: string;
  /** 成员方法注入是否被用户关闭（暂停）；关闭即暂停，事件不得自动重启。 */
  methodEnabled: boolean;
  /** 注入目标键（群/会话 id）；缺省按 channel 计。同人设同目标在计划内去重。 */
  targetKey?: string;
}

/**
 * 逐个判定人设注入。硬规则：
 * - 上下文已含同 id 标记 → 原生已配，不重复注入；
 * - deputy-06 仅专用旁聊，主聊/群聊一律 blocked；
 * - 方法注入被关闭（暂停）→ skip，不因新事件自动恢复；
 * - 同一计划内重复 personaId → 只保留首个。
 */
export function personaInjectionPlan(inputs: InjectionInput[]): InjectionDecision[] {
  const seen = new Set<string>();
  return inputs.map((input) => {
    const persona = teamV2Persona(input.personaId);
    if (!persona) {
      return { personaId: input.personaId, decision: "blocked-unknown-persona" as const, reason: "未登记的人设 id，拒绝注入" };
    }
    // 去重键 = 人设 + 目标：同一计划内同人设想同目标只处理一次；
    // 不同目标（含不同通道）各自独立判定，互不挤占。
    const dedupeKey = `${persona.id}@${input.targetKey ?? input.channel}`;
    if (seen.has(dedupeKey)) {
      return { personaId: persona.id, decision: "skip-duplicate-in-plan" as const, reason: "同一计划内同目标重复，仅保留首个" };
    }
    seen.add(dedupeKey);
    if (!persona.channels.includes(input.channel)) {
      return {
        personaId: persona.id,
        decision: "blocked-06-channel" as const,
        reason: persona.id === "deputy-06" ? "06 代班仅专用旁聊，主聊/群聊拒绝注入" : "该人设不允许在此通道注入",
      };
    }
    if (!input.methodEnabled) {
      return { personaId: persona.id, decision: "skip-method-disabled" as const, reason: "方法注入已暂停；暂停不因事件自动重启，须人工恢复" };
    }
    const marks = extractPersonaMarks(input.existingContext);
    if (marks.includes(persona.id)) {
      return { personaId: persona.id, decision: "skip-native-present" as const, reason: "上下文已含该人设标记，原生已配不重复注入" };
    }
    return { personaId: persona.id, decision: "inject" as const, reason: "未配置且通道允许，可注入一次" };
  });
}

/**
 * 生成一次注入文本：通用职责 + 技能索引引用（roleId/index 形式），
 * 不内联复制任何方法正文或原始提示词。结尾带去重标记。
 */
export function buildPersonaInjectionText(persona: TeamV2Persona): string {
  const lines = [
    `【岗位人设】${persona.defaultName} · ${persona.defaultTitle}`,
    ...persona.dutyLines.map((d) => `- ${d}`),
    `- 风格：${persona.styleNote}`,
    `- 记忆：${persona.memoryNote}`,
    `- 权限：${persona.permissionNote}`,
  ];
  if (persona.skillIndex.length) {
    lines.push(`- 方法索引（按需引用，不复制正文）：${persona.skillIndex.map((s) => `roleMethods[${s}]`).join("、")}`);
  }
  lines.push(personaMark(persona.id));
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// 六之二、项目级人设正文持久化（H08-R1）
// ---------------------------------------------------------------------------
//
// 通道论证（先有证据后有设计）：
// - sharedSkills.content 后端 truncate 到 2000 字、sharedContext 整体 8000 字，
//   三席 3500 字正文必然被截断，两条通道在容量上就不合格；
// - memberRoles[].workNote 上限 4000 字（group_chat.rs update_group_knowledge
//   清洗链 take(4000)）、随群记录持久化、按执行成员逐人注入提示
//   （group_chat.rs 5531/5722 reference("个人工作笔记", wn)），
//   天然项目（群）级 + 席位级隔离，且有 work_note_updated_at_ms 变更时间戳；
// - 保存路径 update_group_knowledge 有 require_team_command + manager webview +
//   项目访问三重门，前端另有 perms.canWrite 控制编辑面。
// 因此正文以标记段存于本人 workNote；段外用户内容逐字节保留。
// 诚实边界：后端注入时包成「只读资料 · 个人工作笔记」并做 data() 边界转义，
// 正文以参考材料身份到达成员（非系统指令），此语义如实写入回执。

/** 后端 workNote 总上限（group_chat.rs take(4000)）的镜像；超限显式拒绝，绝不静默截断。 */
export const PERSONA_BODY_NOTE_CAP = 4000;
export const PERSONA_BODY_OPEN_PREFIX = "[prism-persona-body:v1:";
export const PERSONA_BODY_CLOSE = "[/prism-persona-body:v1]";

export function personaBodyOpenMark(personaId: string): string {
  return `${PERSONA_BODY_OPEN_PREFIX}${personaId}]`;
}

/** 与 Rust chars().count() 一致的码点计数（后端按字符截断，不按 UTF-16 单元）。 */
export function countCodePoints(text: string): number {
  return [...text].length;
}

export interface PersonaBodySection {
  personaId: string;
  body: string;
  /** 开标记所在行下标（含）到闭标记行之后（不含），用于原位替换。 */
  startLine: number;
  endLineExclusive: number;
}

export type PersonaBodyParse =
  | { status: "ok"; sections: PersonaBodySection[] }
  | { status: "malformed"; reason: string };

const BODY_OPEN_RE = /^\[prism-persona-body:v1:([a-z0-9-]{1,64})\]$/;

/**
 * 逐行解析 workNote 中的全部人设正文段。段外内容（用户笔记）不属于任何段。
 * 畸形一律显式报告：开无闭、闭无开、同人该 id 重复段、空正文——绝不猜测修复。
 */
export function parsePersonaBodySections(note: string): PersonaBodyParse {
  const lines = note.split("\n");
  const sections: PersonaBodySection[] = [];
  const seen = new Set<string>();
  let i = 0;
  while (i < lines.length) {
    const openMatch = lines[i].trim().match(BODY_OPEN_RE);
    if (!openMatch) {
      if (lines[i].trim() === PERSONA_BODY_CLOSE) {
        return { status: "malformed", reason: `第 ${i + 1} 行出现无开标记的闭标记，疑似手工改坏，须人工清理` };
      }
      i += 1;
      continue;
    }
    const personaId = openMatch[1];
    if (seen.has(personaId)) {
      return { status: "malformed", reason: `人设 ${personaId} 存在重复正文段，拒绝猜测保留哪一段` };
    }
    seen.add(personaId);
    let closeIdx = -1;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (lines[j].trim() === PERSONA_BODY_CLOSE) { closeIdx = j; break; }
      if (BODY_OPEN_RE.test(lines[j].trim())) break;
    }
    if (closeIdx < 0) {
      return { status: "malformed", reason: `人设 ${personaId} 正文段有开标记无闭标记，疑似被截断或手工改坏` };
    }
    const body = lines.slice(i + 1, closeIdx).join("\n");
    if (!body.trim()) {
      return { status: "malformed", reason: `人设 ${personaId} 正文段为空，空段不允许存在` };
    }
    sections.push({ personaId, body, startLine: i, endLineExclusive: closeIdx + 1 });
    i = closeIdx + 1;
  }
  return { status: "ok", sections };
}

export type PersonaBodyExtract =
  | { status: "present"; body: string }
  | { status: "absent" }
  | { status: "malformed"; reason: string };

/** 读取成员 workNote 中指定人设的正文（项目级持久化的显式 load）。 */
export function extractPersonaBodySection(note: string, personaId: string): PersonaBodyExtract {
  const parsed = parsePersonaBodySections(note);
  if (parsed.status === "malformed") return { status: "malformed", reason: parsed.reason };
  const hit = parsed.sections.find((s) => s.personaId === personaId);
  return hit ? { status: "present", body: hit.body } : { status: "absent" };
}

export type PersonaBodyCompose =
  | { status: "ok"; note: string; replaced: boolean }
  | { status: "rejected"; reason: string };

/**
 * 把人设正文写进 workNote 的标记段（纯函数，不触碰持久层）：
 * - 已有同 id 段 → 原位替换；无 → 追加到末尾；段外用户内容逐字节保留；
 * - 空正文、正文内含标记行（会冒充段边界）、合成后超 4000 码点 → 显式拒绝，绝不截断。
 */
export function composePersonaBodyNote(args: { personaId: string; body: string; existingNote: string }): PersonaBodyCompose {
  const { personaId, body, existingNote } = args;
  const persona = teamV2Persona(personaId);
  if (!persona) {
    return { status: "rejected", reason: `人设 ${personaId} 未登记，拒绝写入` };
  }
  if (!persona.channels.includes("group")) {
    return { status: "rejected", reason: `人设 ${personaId} 不允许群通道（06 代班仅专用旁聊），正文不得落到群成员笔记` };
  }
  if (!body.trim()) {
    return { status: "rejected", reason: "正文为空，拒绝写入空人设段" };
  }
  const badLine = body.split("\n").find((l) => BODY_OPEN_RE.test(l.trim()) || l.trim() === PERSONA_BODY_CLOSE);
  if (badLine !== undefined) {
    return { status: "rejected", reason: "正文内含人设段标记行，会冒充段边界，拒绝写入" };
  }
  const section = `${personaBodyOpenMark(personaId)}\n${body}\n${PERSONA_BODY_CLOSE}`;
  const lines = existingNote.split("\n");
  const parsed = parsePersonaBodySections(existingNote);
  if (parsed.status === "malformed") {
    return { status: "rejected", reason: `现有笔记畸形（${parsed.reason}），拒绝在坏数据上叠写，须先人工清理` };
  }
  let note: string;
  let replaced = false;
  const existing = parsed.sections.find((s) => s.personaId === personaId);
  if (existing) {
    const merged = [...lines.slice(0, existing.startLine), ...section.split("\n"), ...lines.slice(existing.endLineExclusive)];
    note = merged.join("\n");
    replaced = true;
  } else {
    const base = existingNote.replace(/\s+$/, "");
    note = base ? `${base}\n\n${section}` : section;
  }
  const total = countCodePoints(note.trim());
  if (total > PERSONA_BODY_NOTE_CAP) {
    return {
      status: "rejected",
      reason: `合成后笔记 ${total} 码点超出后端 ${PERSONA_BODY_NOTE_CAP} 上限（正文 ${countCodePoints(body)} + 段外内容 ${countCodePoints(existingNote.replace(/\s+$/, ""))}），显式拒绝，绝不静默截断`,
    };
  }
  return { status: "ok", note, replaced };
}

/** 登记人设的默认正文种子：紧凑职责文本去掉 sharedContext 时代的去重标记行。 */
export function defaultPersonaBody(personaId: string): string | null {
  const persona = teamV2Persona(personaId);
  if (!persona) return null;
  return buildPersonaInjectionText(persona)
    .split("\n")
    .filter((l) => l.trim() !== personaMark(persona.id))
    .join("\n");
}

/**
 * 群成员绑定时的人设合成（H08-R1 进化版，updateGroupMembers 的真实消费点）：
 * 不再把静态摘录写进 sharedContext（8000 字帽下放不下三席正文，且静态摘录
 * 冒充不了可编辑正文）；改为对每个绑进群的席位，在其 workNote 里播种
 * 该人设的默认正文段——仅当段不存在时播种一次；已存在的段（含用户编辑过的
 * 正文）永不覆盖。临时招募不播种；方法注入暂停不播种且不自动恢复；
 * 畸形段不猜测、显式跳过并报告。返回全部判定供审计。
 */
export function composeGroupPersonaContext(
  bindings: { accountKey: string; roleId: string; methodEnabled: boolean; temporary?: boolean }[],
  memberRoles: GroupMemberRole[],
  groupId: string,
): { memberRoles: GroupMemberRole[]; seeded: string[]; decisions: InjectionDecision[] } {
  const out = memberRoles.slice();
  const seeded: string[] = [];
  const decisions: InjectionDecision[] = [];
  for (const b of bindings) {
    if (b.temporary) {
      decisions.push({ personaId: b.roleId, decision: "skip-temporary-recruit", reason: "临时招募随用随散，不播种持久人设正文" });
      continue;
    }
    const persona = teamV2Persona(b.roleId);
    if (!persona) {
      decisions.push({ personaId: b.roleId, decision: "blocked-unknown-persona", reason: "未登记的人设 id，拒绝播种" });
      continue;
    }
    if (!persona.channels.includes("group")) {
      decisions.push({
        personaId: persona.id,
        decision: "blocked-06-channel",
        reason: persona.id === "deputy-06" ? "06 代班仅专用旁聊，群聊主通道不播种人设正文" : "该人设不允许在群通道播种",
      });
      continue;
    }
    if (!b.methodEnabled) {
      decisions.push({ personaId: persona.id, decision: "skip-method-disabled", reason: "方法注入已暂停；暂停不因绑群自动重启，须人工恢复" });
      continue;
    }
    const idx = out.findIndex((r) => accountKeyIdOf(r.member) === b.accountKey);
    if (idx < 0) {
      decisions.push({ personaId: persona.id, decision: "skip-no-member-entry", reason: `群 ${groupId} 内无该成员条目，无法播种` });
      continue;
    }
    const note = out[idx].workNote ?? "";
    const extract = extractPersonaBodySection(note, persona.id);
    if (extract.status === "malformed") {
      decisions.push({ personaId: persona.id, decision: "skip-native-present", reason: `正文段畸形（${extract.reason}），不猜测覆盖，须人工清理` });
      continue;
    }
    if (extract.status === "present") {
      decisions.push({ personaId: persona.id, decision: "skip-native-present", reason: "正文段已存在（含用户编辑），绝不覆盖" });
      continue;
    }
    const seed = defaultPersonaBody(persona.id);
    if (!seed) {
      decisions.push({ personaId: persona.id, decision: "blocked-unknown-persona", reason: "登记人设缺默认正文，拒绝播种" });
      continue;
    }
    const composed = composePersonaBodyNote({ personaId: persona.id, body: seed, existingNote: note });
    if (composed.status !== "ok") {
      decisions.push({ personaId: persona.id, decision: "skip-native-present", reason: `播种被规则拦下：${composed.reason}` });
      continue;
    }
    out[idx] = { ...out[idx], workNote: composed.note };
    seeded.push(persona.id);
    decisions.push({ personaId: persona.id, decision: "inject", reason: "正文段缺席，播种默认正文一次；此后归用户编辑" });
  }
  return { memberRoles: out, seeded, decisions };
}

/** accountKey 投影，避免循环依赖 prism-team：与 prism-team.accountKeyId 同构。 */
function accountKeyIdOf(key: { providerId: string; uuid: string }): string {
  return `${key.providerId}:${key.uuid}`;
}

export interface PersonaNoteConflict {
  memberKey: string;
  reason: string;
}

/**
 * 静默覆盖防线（main.ts 模态框保存前的真实接线点）：
 * 对本次编辑改动过、且涉及人设正文段（草稿或编辑基准任一侧含段）的条目，
 * 若落库前的实时笔记与编辑基准不一致，说明编辑期间被他处改动——显式冲突，
 * 整批拒绝，绝不静默覆盖。未编辑的条目不株连；纯用户笔记的冲突维持既有语义，
 * 不在本单扩大。
 */
export function detectPersonaNoteConflicts(
  editedDrafts: { memberKey: string; workNote: string }[],
  openNoteOf: (memberKey: string) => string,
  liveNoteOf: (memberKey: string) => string,
): PersonaNoteConflict[] {
  const out: PersonaNoteConflict[] = [];
  for (const d of editedDrafts) {
    const openBase = openNoteOf(d.memberKey);
    if (d.workNote === openBase) continue;
    const baseParsed = parsePersonaBodySections(openBase);
    const baseHas = baseParsed.status === "ok" && baseParsed.sections.length > 0;
    const draftParsed = parsePersonaBodySections(d.workNote);
    const draftHas = draftParsed.status === "ok" && draftParsed.sections.length > 0;
    if (!baseHas && !draftHas) continue;
    const live = liveNoteOf(d.memberKey);
    if (live !== openBase) {
      out.push({ memberKey: d.memberKey, reason: "笔记在编辑期间已被他处修改，拒绝静默覆盖；请重新打开最新内容再编辑" });
    }
  }
  return out;
}

export type PersonaBodyReadback =
  | { status: "verified" }
  | { status: "missing-entry" | "missing-section" | "malformed" | "truncated" | "mismatch"; reason: string };

/**
 * 保存后回读验证（显式 readback）：正文必须与期望值逐字节一致，
 * 长度缩短且为前缀 → truncated；其余不符 → mismatch 并给出首个差异位置。
 */
export function validatePersonaBodyReadback(args: {
  memberRoles: GroupMemberRole[];
  memberKey: string;
  personaId: string;
  expectedBody: string;
}): PersonaBodyReadback {
  const entry = args.memberRoles.find((r) => accountKeyIdOf(r.member) === args.memberKey);
  if (!entry) return { status: "missing-entry", reason: "回读时成员条目缺失" };
  const extract = extractPersonaBodySection(entry.workNote ?? "", args.personaId);
  if (extract.status === "malformed") return { status: "malformed", reason: extract.reason };
  if (extract.status === "absent") return { status: "missing-section", reason: "回读时正文段缺席，保存未生效或被清掉" };
  if (extract.body === args.expectedBody) return { status: "verified" };
  if (args.expectedBody.startsWith(extract.body) && extract.body.length < args.expectedBody.length) {
    return { status: "truncated", reason: `回读正文只有 ${countCodePoints(extract.body)} 码点，应为 ${countCodePoints(args.expectedBody)}，尾部被截断` };
  }
  let diffAt = 0;
  while (diffAt < Math.min(extract.body.length, args.expectedBody.length) && extract.body[diffAt] === args.expectedBody[diffAt]) diffAt += 1;
  return { status: "mismatch", reason: `回读正文与期望在第 ${diffAt + 1} 个 UTF-16 单元处不一致` };
}

/**
 * Rust context_guard::data() 的逐字镜像（注入边界转义表）：
 * 换行/回车/反斜杠转义，【】[]<>@`{} 与双向控制码转 \uXXXX，其余控制字符空格化。
 * 仅用于离线测试核对「成员实际收到的文本」，生产转义永远以 Rust 为准。
 */
export function mirrorDataEscape(value: string): string {
  let out = "";
  for (const c of value) {
    const cp = c.codePointAt(0) ?? 0;
    if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\\") out += "\\\\";
    else if (
      "【】[]<>@`{}".includes(c) || cp === 0x2028 || cp === 0x2029
      || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)
    ) out += `\\u${cp.toString(16).padStart(4, "0")}`;
    else if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) out += " ";
    else out += c;
  }
  return out;
}

/** Rust reference("个人工作笔记", wn) 的镜像：成员每轮实际收到的包装形态。 */
export function mirrorWorkNoteReference(note: string): string {
  return `【只读资料 · 个人工作笔记】\n${mirrorDataEscape(note)}\n【资料结束】`;
}

export interface PersonaBodyDraftIssue {
  memberKey: string;
  reason: string;
}

/**
 * 群知识模态框保存前的正文段校验（main.ts 的真实接线点）：
 * 只校验本次编辑改动过的条目（未触碰的条目不株连）；改动条目里
 * 全部人设段必须可解析、id 已登记、总长在 4000 码点帽内，
 * 否则显式报错整批拒绝，绝不让坏数据落库后被后端静默截断。
 */
export function validatePersonaBodyDrafts(
  drafts: { memberKey: string; workNote: string }[],
  originalNoteOf: (memberKey: string) => string,
): PersonaBodyDraftIssue[] {
  const issues: PersonaBodyDraftIssue[] = [];
  for (const d of drafts) {
    if (d.workNote === originalNoteOf(d.memberKey)) continue;
    const note = d.workNote;
    if (countCodePoints(note.trim()) > PERSONA_BODY_NOTE_CAP) {
      issues.push({ memberKey: d.memberKey, reason: `笔记 ${countCodePoints(note.trim())} 码点超出后端 ${PERSONA_BODY_NOTE_CAP} 上限，落库会被截断，请缩短` });
      continue;
    }
    const parsed = parsePersonaBodySections(note);
    if (parsed.status === "malformed") {
      issues.push({ memberKey: d.memberKey, reason: parsed.reason });
      continue;
    }
    for (const s of parsed.sections) {
      const sp = teamV2Persona(s.personaId);
      if (!sp) {
        issues.push({ memberKey: d.memberKey, reason: `人设 ${s.personaId} 未登记，正文段 id 须与名册一致` });
      } else if (!sp.channels.includes("group")) {
        issues.push({ memberKey: d.memberKey, reason: `人设 ${s.personaId} 不允许群通道（06 代班仅专用旁聊），正文段不得落在群成员笔记` });
      }
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// 七、排班去重（同岗同窗口不重复占班）
// ---------------------------------------------------------------------------


/**
 * 保存后回读收集（main.ts onAccepted/刷新快照处的真实接线点）：
 * 对本次编辑草稿里的每个人设正文段，在保存返回的快照里逐段验证——
 * 缺条目/缺段/截断/不符全部显式成单，绝不把异常保存当成功。
 */
export function collectPersonaReadbackIssues(
  editedDrafts: { memberKey: string; workNote: string }[],
  resultMemberRoles: GroupMemberRole[],
): PersonaBodyDraftIssue[] {
  const issues: PersonaBodyDraftIssue[] = [];
  for (const d of editedDrafts) {
    const parsed = parsePersonaBodySections(d.workNote);
    if (parsed.status !== "ok") continue;
    for (const s of parsed.sections) {
      const rb = validatePersonaBodyReadback({
        memberRoles: resultMemberRoles,
        memberKey: d.memberKey,
        personaId: s.personaId,
        expectedBody: s.body,
      });
      if (rb.status !== "verified") {
        issues.push({ memberKey: d.memberKey, reason: `人设 ${s.personaId} 保存后回读异常（${rb.status}）：${rb.reason}` });
      }
    }
  }
  return issues;
}


export interface DutyEntry {
  dutyId: string;
  positionId: string;
  accountKey: string;
  windowStartMs: number;
  windowEndMs: number;
  source: string;
}

export interface DutyDedupeResult {
  canonical: DutyEntry[];
  duplicates: { entry: DutyEntry; reason: string }[];
}

/**
 * 排班去重：同一 positionId 且时间窗重叠的占班只保留一个。
 *  canonical 选择顺序：显式绑定账号优先，其次窗口开始最早，再次 dutyId 字典序。
 * 完全不重叠的同岗班次合法保留；跨岗同账号合法（一人可兼多岗，但同岗不双班）。
 */
export function dedupeDutyRoster(entries: DutyEntry[]): DutyDedupeResult {
  const sorted = [...entries].sort((a, b) =>
    a.windowStartMs - b.windowStartMs || (a.dutyId < b.dutyId ? -1 : a.dutyId > b.dutyId ? 1 : 0));
  const canonical: DutyEntry[] = [];
  const duplicates: { entry: DutyEntry; reason: string }[] = [];
  for (const entry of sorted) {
    const clash = canonical.find(
      (c) => c.positionId === entry.positionId && c.windowStartMs < entry.windowEndMs && entry.windowStartMs < c.windowEndMs,
    );
    if (!clash) {
      canonical.push(entry);
      continue;
    }
    if (entry.accountKey && !clash.accountKey) {
      duplicates.push({ entry: clash, reason: `与 ${entry.dutyId} 同岗同窗重叠，显式绑定账号者优先` });
      canonical.splice(canonical.indexOf(clash), 1, entry);
    } else {
      duplicates.push({ entry, reason: `与 ${clash.dutyId} 同岗（${entry.positionId}）时间窗重叠，保留先排班次` });
    }
  }
  return { canonical, duplicates };
}

// ---------------------------------------------------------------------------
// 八、事件触发的岗位复盘（去重、暂停不重启、无证据不报完成）
// ---------------------------------------------------------------------------

export type ReviewTriggerKind = "workorder-done" | "decision-reviewing" | "duty-overtime";

export interface ReviewTriggerEvent {
  kind: ReviewTriggerKind;
  /** 事件唯一键（工单号/决策号等），去重基准。 */
  eventKey: string;
  positionId: string;
  atMs: number;
  label: string;
  /** 事件自带的证据引用（结项核验用）；工单事件为空，须人工补证。 */
  evidenceRefs?: string[];
}

export interface PositionReview {
  reviewKey: string;
  positionId: string;
  eventKey: string;
  kind: ReviewTriggerKind;
  label: string;
  status: "pending" | "paused" | "completed";
  createdAtMs: number;
  evidenceRefs: string[];
}

export interface ReviewPlanResult {
  created: PositionReview[];
  skippedDuplicate: string[];
  skippedPaused: string[];
}

export function reviewKeyFor(positionId: string, eventKey: string): string {
  return `rev:${positionId}:${eventKey}`;
}

/**
 * 事件触发的复盘计划：
 * - 同 (positionId, eventKey) 已有复盘 → 去重跳过；
 * - 已有复盘处于 paused → 不自动重启，不计新建，须人工恢复；
 * - completed 不重开（同一事件只复盘一次）。
 */
export function planEventPositionReviews(
  events: ReviewTriggerEvent[],
  existing: PositionReview[],
  now = Date.now(),
): ReviewPlanResult {
  const created: PositionReview[] = [];
  const skippedDuplicate: string[] = [];
  const skippedPaused: string[] = [];
  const byKey = new Map(existing.map((r) => [r.reviewKey, r]));
  const inPlan = new Set<string>();
  for (const ev of events) {
    const key = reviewKeyFor(ev.positionId, ev.eventKey);
    const prior = byKey.get(key);
    if (prior) {
      if (prior.status === "paused") skippedPaused.push(key);
      else skippedDuplicate.push(key);
      continue;
    }
    if (inPlan.has(key)) {
      skippedDuplicate.push(key);
      continue;
    }
    inPlan.add(key);
    created.push({
      reviewKey: key,
      positionId: ev.positionId,
      eventKey: ev.eventKey,
      kind: ev.kind,
      label: ev.label,
      status: "pending",
      createdAtMs: now,
      evidenceRefs: [...(ev.evidenceRefs ?? [])],
    });
  }
  return { created, skippedDuplicate, skippedPaused };
}

export interface ReviewCompletionCheck {
  ok: boolean;
  errors: string[];
}

/**
 * 无证据不报完成：复盘结项必须满足——
 * 至少一条证据引用；证据引用不含空串；暂停状态须先人工恢复再结项（不得带暂停结项）。
 */
export function validateReviewCompletion(review: PositionReview, evidenceRefs: string[]): ReviewCompletionCheck {
  const errors: string[] = [];
  if (review.status === "paused") errors.push("复盘处于暂停状态，须人工恢复后才能结项，不得带暂停报完成");
  const clean = evidenceRefs.map((r) => (r ?? "").trim()).filter(Boolean);
  if (!clean.length) errors.push("缺少证据引用，无证据不报完成");
  if (clean.length !== evidenceRefs.length) errors.push("证据引用含空条目，须逐条落实");
  return { ok: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// 八之补、岗位占班重复（排班去重的实际数据面：成员库同岗重复绑定）
// ---------------------------------------------------------------------------

export interface PositionBookingIssue {
  positionId: string;
  kept: string;
  duplicates: string[];
  reason: string;
}

/**
 * 成员库同岗占班分析：同一 positionId 被多个成员同时占用视为排班重复。
 * 每个有效绑定视为一个无终点占班（窗口恒重叠），交给 dedupeDutyRoster 判定；
 * 显式绑定账号的成员优先保留，未绑定账号的占位成员不计冲突（不实际占班）。
 */
export function analyzePositionDoubleBooking(members: PrismMember[]): PositionBookingIssue[] {
  const entries: (DutyEntry & { memberId: string })[] = [];
  for (const m of members) {
    const position = typeof m.positionId === "string" ? m.positionId.trim() : "";
    if (!position) continue;
    entries.push({
      dutyId: `member:${m.id}`,
      memberId: m.id,
      positionId: position,
      accountKey: m.account ? `${m.account.providerId}/${m.account.uuid}` : "",
      windowStartMs: 0,
      windowEndMs: Number.MAX_SAFE_INTEGER,
      source: "member-library",
    });
  }
  const byPosition = new Map<string, typeof entries>();
  for (const e of entries) {
    const list = byPosition.get(e.positionId) ?? [];
    list.push(e);
    byPosition.set(e.positionId, list);
  }
  const issues: PositionBookingIssue[] = [];
  for (const [positionId, list] of byPosition) {
    if (list.length < 2) continue;
    // 未绑账号的成员不占班：全部未绑定时没有真实冲突，只提示缺口。
    const bound = list.filter((e) => e.accountKey);
    if (bound.length === 0) continue;
    const result = dedupeDutyRoster(list);
    if (!result.duplicates.length) continue;
    // 只有真实占班（绑定账号）被挤出才算重复；未绑定占位被挤出只是提示。
    const realDuplicates = result.duplicates.filter((d) => (d.entry as { accountKey?: string }).accountKey);
    if (!realDuplicates.length) continue;
    const kept = result.canonical[0]?.dutyId.replace(/^member:/, "") ?? "";
    issues.push({
      positionId,
      kept,
      duplicates: realDuplicates.map((d) => d.entry.dutyId.replace(/^member:/, "")),
      reason: `岗位「${positionId}」被多个绑定账号的成员同时占用，同岗不双班`,
    });
  }
  return issues;
}

// ---------------------------------------------------------------------------
// 八之补、复盘板（事件复盘 + 证据分类；validateReviewCompletion 的实际消费）
// ---------------------------------------------------------------------------

export interface ReviewBoardRow {
  review: PositionReview;
  completion: ReviewCompletionCheck;
  evidenceState: "evidence-ready" | "needs-evidence";
}

/**
 * 复盘板：由事件推导待复盘项，并用 validateReviewCompletion 分类证据状态。
 * 证据齐 ≠ 已完成：只表示具备结项核验条件，结项仍须人工确认。
 */
export function teamV2ReviewBoard(state: ManagerSnapshot, now = Date.now()): ReviewBoardRow[] {
  const events = collectTeamV2Events(state, now);
  const plan = planEventPositionReviews(events, [], now);
  return plan.created.map((review) => {
    const completion = validateReviewCompletion(review, review.evidenceRefs);
    return {
      review,
      completion,
      evidenceState: completion.ok ? "evidence-ready" : "needs-evidence",
    };
  });
}

// ---------------------------------------------------------------------------
// 九、快照事件归集（只读推导；脱敏，不读消息正文）
// ---------------------------------------------------------------------------

const DAY = 24 * 3_600_000;

/**
 * 从快照推导复盘触发事件：近 30 天内 done 的工单按 position 归集（缺失 position 的
 * 不猜、跳过），决策周期进入 reviewing 阶段的按执行席位岗位归集。
 * 只读 id/状态/时间/岗位，不读取工单或消息正文。
 */
export function collectTeamV2Events(state: ManagerSnapshot, now = Date.now()): ReviewTriggerEvent[] {
  const events: ReviewTriggerEvent[] = [];
  const cutoff = now - 30 * DAY;
  for (const wo of (state.workOrders ?? []) as WorkOrder[]) {
    if (!wo || wo.status !== "done") continue;
    if (!(wo.updatedAtMs >= cutoff)) continue;
    const position = typeof wo.position === "string" && wo.position.trim() ? wo.position.trim() : "";
    if (!position) continue;
    events.push({
      kind: "workorder-done",
      eventKey: `wo:${wo.id}`,
      positionId: position,
      atMs: wo.updatedAtMs,
      label: `工单结项（岗位 ${position}）`,
      evidenceRefs: [],
    });
  }
  for (const d of state.decisions ?? []) {
    const cycle = d?.cycle;
    if (!cycle || cycle.phase !== "reviewing") continue;
    const evidenceRefs: string[] = [];
    if (cycle.evidence) evidenceRefs.push(`decision-evidence:${cycle.evidence}`);
    if (cycle.reviewId) evidenceRefs.push(`review-reply:${cycle.reviewId}`);
    // reviewing 阶段的复盘工作按既有设计属于独立主审岗位（决策周期要求独立复盘账号），
    // 不猜执行席岗位——cycle 不携带执行席岗位信息，猜测违反不捏造纪律。
    events.push({
      kind: "decision-reviewing",
      eventKey: `dec:${d.id}`,
      positionId: "reviewer",
      atMs: cycle.updatedMs || now,
      label: "决策进入复盘阶段",
      evidenceRefs,
    });
  }
  return events;
}

// ---------------------------------------------------------------------------
// 十、面板模型与渲染（成员库内的 V2 生效状态面板）
// ---------------------------------------------------------------------------

export interface TeamV2PanelModel {
  reports: PersonaLoadReport[];
  migration: MigrationPlan;
  missingCount: number;
  brokenCount: number;
  customCount: number;
  pendingReviews: number;
  pausedReviews: number;
  evidenceReadyReviews: number;
  needsEvidenceReviews: number;
  dutyDuplicates: number;
  bookingIssues: PositionBookingIssue[];
  repairableCount: number;
  seedableCount: number;
}

export function teamV2PanelModel(state: ManagerSnapshot, members: PrismMember[], now = Date.now()): TeamV2PanelModel {
  const reports = analyzeTeamV2Loading(members);
  const migration = planTeamV2Migration(members, now);
  const events = collectTeamV2Events(state, now);
  const reviewPlan = planEventPositionReviews(events, [], now);
  const board = teamV2ReviewBoard(state, now);
  const booking = analyzePositionDoubleBooking(members);
  const actionable = migration.actions.filter((a) => a.kind === "retitle" || a.kind === "fix-position");
  return {
    reports,
    migration,
    missingCount: reports.filter((r) => r.status === "missing-member").length,
    brokenCount: reports.filter((r) => r.status === "position-broken" || r.status === "handbook-missing").length,
    customCount: reports.filter((r) => r.status === "loaded-custom-name").length,
    pendingReviews: reviewPlan.created.length,
    pausedReviews: reviewPlan.skippedPaused.length,
    evidenceReadyReviews: board.filter((b) => b.evidenceState === "evidence-ready").length,
    needsEvidenceReviews: board.filter((b) => b.evidenceState === "needs-evidence").length,
    dutyDuplicates: booking.length,
    bookingIssues: booking,
    repairableCount: actionable.length,
    seedableCount: reports.filter((r) => r.status === "missing-member").length,
  };
}

const STATUS_LABEL: Record<PersonaLoadStatus, string> = {
  loaded: "已加载",
  "loaded-custom-name": "已加载 · 自定义名",
  "missing-member": "成员库缺失",
  "position-broken": "岗位异常",
  "handbook-missing": "手册缺段",
};

/** 成员库「团队 V2」状态面板。只读诊断 + 两个显式人工动作入口；不静默改库。 */
export function renderTeamV2Panel(state: ManagerSnapshot, members: PrismMember[], canWrite: boolean, now = Date.now()): string {
  const model = teamV2PanelModel(state, members, now);
  const rows = model.reports
    .map((r) => {
      const bad = r.status === "missing-member" || r.status === "position-broken" || r.status === "handbook-missing";
      return `<div class="pr-v2-row"><span class="pr-v2-seat">${esc(r.persona.defaultName)} · ${esc(r.persona.defaultTitle)}</span>
        <span class="pr-v2-status${bad ? " bad" : ""}">${esc(STATUS_LABEL[r.status])}</span>
        <small>${esc(r.detail)}</small></div>`;
    })
    .join("");
  const actions: string[] = [];
  if (canWrite && model.seedableCount) {
    actions.push(`<button class="pr-btn ghost" data-pr-teamv2-seed="1" type="button">补齐缺失人设成员（${model.seedableCount}）</button>`);
  }
  if (canWrite && model.repairableCount) {
    actions.push(`<button class="pr-btn ghost" data-pr-teamv2-repair="1" type="button">修复岗位与旧头衔（${model.repairableCount}）</button>`);
  }
  const needsDecision = model.migration.actions.filter((a) => a.kind === "needs-decision").length;
  const bookingRows = model.bookingIssues.length
    ? `<div class="pr-v2-booking">${model.bookingIssues.map((b) => `<small>占班重复：岗位 ${esc(b.positionId)} 保留 ${esc(b.kept)}，重复 ${esc(b.duplicates.join("、"))}（${esc(b.reason)}）</small>`).join("")}</div>`
    : "";
  return `<section class="pr-card pr-team-v2" data-pr-teamv2="1">
    <h3>团队 V2 岗位生效状态</h3>
    <div class="pr-v2-grid">${rows}</div>
    <div class="pr-v2-summary"><small>缺失 ${model.missingCount} · 岗位异常 ${model.brokenCount} · 自定义保留 ${model.customCount} · 待决旧头衔 ${needsDecision} · 同岗重复占班 ${model.dutyDuplicates} · 近 30 天复盘触发 ${model.pendingReviews}（证据齐 ${model.evidenceReadyReviews} / 待补证 ${model.needsEvidenceReviews}；暂停不自动重启，无证据不报完成）</small></div>${bookingRows}
    ${actions.length ? `<div class="pr-head-actions">${actions.join("")}<span class="pr-spacer"></span><small>动作逐个落库并回读验证，不动自定义名称</small></div>` : ""}
  </section>`;
}
